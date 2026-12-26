// javaPayment.client.js

const { z } = require('zod');
const { getJavaSandboxOrigin } =
  require('./javaPaymentEnvironment');

// ========================================
// CONFIGURATION
// ========================================

// Warm the cloud service before checkout tests. Requests remain bounded,
// and writes are not automatically retried after an uncertain outcome.
const REQUEST_TIMEOUT_MS = 15000;

const PAYMENT_STATUSES = [
  'CREATED',
  'INITIATED',
  'PENDING',
  'SUCCESS',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'REFUNDED'
];

// ========================================
// CUSTOM ERROR
// ========================================

class JavaPaymentError extends Error {
  constructor(message, statusCode = 502, code = 'JAVA_PAYMENT_ERROR') {
    super(message);

    this.name = 'JavaPaymentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

// ========================================
// REQUEST AND RESPONSE SCHEMAS
// ========================================

const transactionIdSchema = z.string().regex(
  /^TXN-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
);

const referenceIdSchema = z.string().trim().min(1).max(100)
  .refine(
    value => value !== '.' && value !== '..',
    'Invalid reference ID'
  );

const paymentAttemptIdSchema = z.string().regex(/^[a-f0-9]{24}$/);
const idempotencyKeySchema = z.string().regex(
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
);

// Java Instant responses are UTC. Allow fractional seconds for
// creation/update/payment timestamps, while preserving the exact
// original strings (including nanosecond precision).
const timestampSchema = z.iso.datetime().refine(
  value => Number.isFinite(Date.parse(value)),
  'Invalid UTC timestamp'
);

// Expiration must contain seconds, with no nonzero fractional digits.
const expirationSchema = timestampSchema.refine(
  value => /T\d{2}:\d{2}:\d{2}(?:\.0+)?Z$/.test(value),
  'Expiration must use whole-second UTC precision'
);

const amountSchema = z.number()
  .min(1)
  .max(9999999999.99)
  .refine(
    value => /^\d+(\.\d{1,2})?$/.test(String(value)),
    'Amount must have at most two decimal places'
  );

const stripeSessionIdSchema = z.string().regex(/^cs_test_[A-Za-z0-9]+$/);
const stripePaymentIntentIdSchema = z.string().regex(/^pi_[A-Za-z0-9]+$/);

const paymentRequestSchema = z.object({
  paymentAttemptId: paymentAttemptIdSchema,
  idempotencyKey: idempotencyKeySchema,
  orderId: referenceIdSchema,
  userId: referenceIdSchema,

  amount: amountSchema,

  currency: z.literal('INR').default('INR'),
  expiresAt: expirationSchema
});

const paymentResponseSchema = z.object({
  paymentAttemptId: paymentAttemptIdSchema.nullable().optional(),
  idempotencyKey: idempotencyKeySchema.nullable().optional(),
  stripeSessionId: stripeSessionIdSchema.nullable().optional(),
  stripePaymentIntentId: stripePaymentIntentIdSchema.nullable().optional(),
  transactionId: transactionIdSchema,
  orderId: referenceIdSchema,
  userId: referenceIdSchema,
  amount: amountSchema,
  currency: z.literal('INR'),
  status: z.enum(PAYMENT_STATUSES),
  expiresAt: expirationSchema.nullable().optional(),

  paymentMethod: z.string().nullable().optional(),
  failureReason: z.string().nullable().optional(),

  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  paidAt: timestampSchema.nullable().optional()
});

const checkoutResponseSchema = z.object({
  transactionId: transactionIdSchema,

  stripeSessionId: stripeSessionIdSchema,

  checkoutUrl: z.string().url().refine(value => {
    try {
      const url = new URL(value);

      return (
        url.protocol === 'https:' &&
        url.hostname === 'checkout.stripe.com' &&
        !url.username &&
        !url.password &&
        !url.port
      );
    } catch {
      return false;
    }
  }, 'Invalid Stripe Checkout URL'),

  status: z.literal('INITIATED'),
  expiresAt: expirationSchema
});

// ========================================
// BASE URL CONFIGURATION
// ========================================

function getBaseUrl() {
  const configuredUrl = process.env.JAVA_PAYMENT_SERVICE_URL?.trim();

  if (!configuredUrl) {
    throw new JavaPaymentError(
      'Java payment service URL is not configured',
      503,
      'JAVA_SERVICE_NOT_CONFIGURED'
    );
  }

  try {
    new URL(configuredUrl);
  } catch {
    throw new JavaPaymentError(
      'Invalid Java payment service URL',
      503,
      'INVALID_SERVICE_URL'
    );
  }

  // The shared policy validates the connected database, Stripe test
  // mode, service token, deployment profile and permitted origin.
  const origin = getJavaSandboxOrigin();

  if (!origin) {
    throw new JavaPaymentError(
      'Java payment sandbox configuration is invalid',
      503,
      'UNSUPPORTED_SERVICE_URL'
    );
  }

  return origin;
}

// ========================================
// REQUEST VALIDATION
// ========================================

function getServiceToken() {
  const token = process.env.PAYMENT_SERVICE_TOKEN;

  if (!token || !/^[a-fA-F0-9]{64}$/.test(token)) {
    throw new JavaPaymentError(
      'Internal payment service token is missing or invalid',
      503,
      'INVALID_SERVICE_TOKEN_CONFIGURATION'
    );
  }

  return token;
}

function validateInput(schema, value) {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new JavaPaymentError(
      'Invalid payment request data',
      400,
      'INVALID_PAYMENT_REQUEST'
    );
  }

  return result.data;
}

// ========================================
// GENERIC HTTP CLIENT
// ========================================

// Never allow an error while discarding an unsuccessful HTTP response
// to hide the original status or response-format error.
async function discardResponseBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cleanup; do not log response content.
  }
}

async function request(
  endpoint,
  {
    method = 'GET',
    body,
    schema
  } = {}
) {
  const token = getServiceToken();
  const url = `${getBaseUrl()}${endpoint}`;

  const headers = {
    Accept: 'application/json',
    'X-Internal-Service-Token': token
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response;

  try {
    response = await fetch(url, {
      method,
      headers,

      body: body === undefined
        ? undefined
        : JSON.stringify(body),

      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),

      redirect: 'error',
      cache: 'no-store'
    });

    // Handle unsuccessful HTTP responses.

    if (!response.ok) {
      await discardResponseBody(response);

      if (response.status === 401 || response.status === 403) {
        throw new JavaPaymentError(
          'Internal payment service authentication failed',
          502,
          'JAVA_SERVICE_AUTH_FAILED'
        );
      }

      if (response.status === 404) {
        throw new JavaPaymentError(
          'Payment transaction not found',
          404,
          'TRANSACTION_NOT_FOUND'
        );
      }

      if (response.status === 409) {
        throw new JavaPaymentError(
          'Payment transaction conflict',
          409,
          'PAYMENT_CONFLICT'
        );
      }

      if (response.status === 400) {
        throw new JavaPaymentError(
          'Payment service rejected the request',
          400,
          'PAYMENT_REQUEST_REJECTED'
        );
      }

      throw new JavaPaymentError(
        'Java payment service returned an error',
        502,
        'JAVA_SERVICE_RESPONSE_ERROR'
      );
    }

    // Parse and validate the response.

    const contentType = (response.headers.get('content-type') || '')
      .split(';')[0].trim().toLowerCase();

    if (contentType !== 'application/json') {
      await discardResponseBody(response);

      throw new JavaPaymentError(
        'Unexpected payment service response format',
        502,
        'INVALID_RESPONSE_FORMAT'
      );
    }

    let data;

    try {
      data = await response.json();
    } catch (error) {
      if (
        error.name === 'TimeoutError' ||
        error.name === 'AbortError'
      ) {
        throw error;
      }

      throw new JavaPaymentError(
        'Invalid JSON response from payment service',
        502,
        'INVALID_JSON_RESPONSE'
      );
    }

    if (!schema) {
      return data;
    }

    const result = schema.safeParse(data);

    if (!result.success) {
      throw new JavaPaymentError(
        'Payment service response validation failed',
        502,
        'INVALID_PAYMENT_RESPONSE'
      );
    }

    return result.data;

  } catch (error) {
    if (error instanceof JavaPaymentError) {
      throw error;
    }

    if (
      error.name === 'TimeoutError' ||
      error.name === 'AbortError'
    ) {
      throw new JavaPaymentError(
        'Java payment service request timed out',
        504,
        'JAVA_SERVICE_TIMEOUT'
      );
    }

    console.error('Java payment communication failed:', {
      errorType: error?.name || 'Error',
      method
    });

    throw new JavaPaymentError(
      'Java payment service is unavailable',
      503,
      'JAVA_SERVICE_UNAVAILABLE'
    );
  }
}

// ========================================
// CREATE PAYMENT TRANSACTION
// ========================================

async function createTransaction(paymentData) {
  const body = validateInput(
    paymentRequestSchema,
    paymentData
  );

  const transaction = await request('/api/payments', {
    method: 'POST',
    body,
    schema: paymentResponseSchema
  });

  if (
    transaction.paymentAttemptId !== body.paymentAttemptId ||
    transaction.idempotencyKey !== body.idempotencyKey ||
    transaction.orderId !== body.orderId ||
    transaction.userId !== body.userId ||
    transaction.amount !== body.amount ||
    transaction.currency !== body.currency ||
    Date.parse(transaction.expiresAt) !== Date.parse(body.expiresAt)
  ) {
    throw new JavaPaymentError(
      'Created transaction details do not match',
      502,
      'TRANSACTION_MISMATCH'
    );
  }

  return transaction;
}

// ========================================
// INITIATE STRIPE CHECKOUT
// ========================================

async function initiateCheckout(transactionId, expectedExpiresAt) {
  const id = validateInput(
    transactionIdSchema,
    transactionId
  );

  const expiration = validateInput(expirationSchema, expectedExpiresAt);

  const checkout = await request(
    `/api/payments/${encodeURIComponent(id)}/checkout`,
    {
      method: 'POST',
      schema: checkoutResponseSchema
    }
  );

  if (checkout.transactionId !== id) {
    throw new JavaPaymentError(
      'Checkout transaction ID does not match',
      502,
      'TRANSACTION_MISMATCH'
    );
  }

  if (Date.parse(checkout.expiresAt) !== Date.parse(expiration)) {
    throw new JavaPaymentError(
      'Checkout expiration does not match payment expiration',
      502,
      'EXPIRATION_MISMATCH'
    );
  }

  if (Date.parse(checkout.expiresAt) <= Date.now()) {
    throw new JavaPaymentError(
      'Checkout session has expired',
      409,
      'CHECKOUT_EXPIRED'
    );
  }

  return checkout;
}

// ========================================
// GET PAYMENT TRANSACTION
// ========================================

async function getTransaction(transactionId) {
  const id = validateInput(
    transactionIdSchema,
    transactionId
  );

  const transaction = await request(
    `/api/payments/${encodeURIComponent(id)}`,
    {
      schema: paymentResponseSchema
    }
  );

  if (transaction.transactionId !== id) {
    throw new JavaPaymentError(
      'Returned transaction ID does not match',
      502,
      'TRANSACTION_MISMATCH'
    );
  }

  return transaction;
}

// ========================================
// GET TRANSACTIONS BY ORDER
// ========================================

async function getTransactionsByOrderId(orderId) {
  const id = validateInput(referenceIdSchema, orderId);

  const transactions = await request(
    `/api/payments/order/${encodeURIComponent(id)}`,
    {
      schema: z.array(paymentResponseSchema)
    }
  );

  if (transactions.some(item => item.orderId !== id)) {
    throw new JavaPaymentError(
      'Returned order transactions do not match',
      502,
      'ORDER_MISMATCH'
    );
  }

  return transactions;
}

// ========================================
// GET TRANSACTIONS BY USER
// ========================================

async function getTransactionsByUserId(userId) {
  const id = validateInput(referenceIdSchema, userId);

  const transactions = await request(
    `/api/payments/user/${encodeURIComponent(id)}`,
    {
      schema: z.array(paymentResponseSchema)
    }
  );

  if (transactions.some(item => item.userId !== id)) {
    throw new JavaPaymentError(
      'Returned user transactions do not match',
      502,
      'USER_MISMATCH'
    );
  }

  return transactions;
}

// ========================================
// EXPORTS
// ========================================

module.exports = {
  JavaPaymentError,
  createTransaction,
  initiateCheckout,
  getTransaction,
  getTransactionsByOrderId,
  getTransactionsByUserId
};
