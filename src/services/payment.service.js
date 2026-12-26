//payment.service.js
const mongoose = require("mongoose");

const Order = require("../models/Order");
const Payment = require("../models/Payment");
const stripe = require("../config/stripe");
const javaPayment = require("./javaPayment.client");
const { syncJavaPayment } = require("./javaPaymentSync.service");

// ========================================
// PAYMENT CONFIGURATION
// ========================================

const CHECKOUT_EXPIRY_MINUTES = 60;

const ACTIVE_PAYMENT_STATUSES = [
  "PENDING",
  "PROCESSING",
  "SUCCESS",
];

const MAX_TRANSACTION_ATTEMPTS = 3;

// Only enable Java checkout for the local development sandbox.
function isJavaSandbox() {
  if (process.env.NODE_ENV === "production" ||
      mongoose.connection.readyState !== 1 ||
      mongoose.connection.name !== "restaurantdb_dev" ||
      !process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")) {
    return false;
  }

  try {
    const url = new URL(process.env.JAVA_PAYMENT_SERVICE_URL || "");
    return ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.port === "8081" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function assertEngineAvailable(engine) {
  if (engine === "NODE") return;
  if (engine === "JAVA" &&
      process.env.JAVA_CHECKOUT_ENABLED === "true" &&
      isJavaSandbox()) return;
  fail("Payment engine is not enabled for checkout", 503);
}

function getConfiguredEngine() {
  const engine = process.env.PAYMENT_ENGINE || "NODE";
  assertEngineAvailable(engine);
  return engine;
}

function getAttemptEngine(payment) {
  return payment.paymentEngine === undefined ? "NODE" : payment.paymentEngine;
}

function createPaymentExpiration() {
  return new Date(
    (Math.floor(Date.now() / 1000) +
      CHECKOUT_EXPIRY_MINUTES * 60) * 1000
  );
}

// ========================================
// VALIDATION HELPERS
// ========================================

const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), {
    statusCode,
  });
};

const isValidId = (id) =>
  typeof id === "string" &&
  /^[a-f0-9]{24}$/i.test(id);

const getFrontendUrl = () => {
  const value = process.env.FRONTEND_URL?.trim();

  if (!value) {
    fail("Frontend URL is not configured", 500);
  }

  let url;

  try {
    url = new URL(value);
  } catch {
    fail("Invalid frontend URL configuration", 500);
  }

  const isLocalhost = [
    "localhost",
    "127.0.0.1",
  ].includes(url.hostname);

  if (
    url.protocol !== "https:" &&
    !(isLocalhost && url.protocol === "http:")
  ) {
    fail("Frontend URL must use HTTPS", 500);
  }

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    fail("Invalid frontend URL configuration", 500);
  }

  return value.replace(/\/+$/, "");
};

const toPaise = (amount) => {
  const value = Math.round(amount * 100);

  if (
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    fail("Invalid payment amount");
  }

  return value;
};

// ========================================
// VALIDATE CUSTOMER ORDER
// ========================================

async function getPayableOrder(
  userId,
  orderId,
  dbSession
) {
  if (!userId) {
    fail("Authentication required", 401);
  }

  if (!isValidId(orderId)) {
    fail("Invalid order ID");
  }

  const order = await Order.findOne({
    _id: orderId,
    user: userId,
  }).session(dbSession);

  if (!order) {
    fail("Order not found", 404);
  }

  if (
    order.paymentMethod !== "ONLINE" ||
    order.paymentProvider !== "STRIPE"
  ) {
    fail("This order does not support Stripe payment");
  }

  if (order.paymentStatus === "PAID") {
    fail("This order has already been paid", 409);
  }

  if (
    order.status !== "PLACED" ||
    !["PENDING", "FAILED"].includes(
      order.paymentStatus
    )
  ) {
    fail("This order cannot be paid", 409);
  }

  if (order.currency !== "INR") {
    fail("Unsupported payment currency");
  }

  return order;
}

// ========================================
// VALIDATE PAYMENT ATTEMPT
// ========================================

function validatePayment(order, payment) {
  const engine = getAttemptEngine(payment);
  assertEngineAvailable(engine);
  if (engine === "NODE" && payment.javaTransactionId) {
    fail("Payment attempt belongs to another payment engine", 409);
  }

  if (
    String(payment.order) !== String(order._id) ||
    String(payment.user) !== String(order.user) ||
    payment.amount !== toPaise(order.totalAmount) ||
    payment.currency !== order.currency ||
    payment.provider !== "STRIPE" ||
    payment.livemode !== false
  ) {
    fail("Payment details do not match the order", 409);
  }

  if (payment.status === "SUCCESS") {
    fail("Payment has already succeeded", 409);
  }

  if (payment.status === "PROCESSING") {
    fail("Payment verification is in progress", 409);
  }

  if (payment.status !== "PENDING") {
    fail("Payment attempt is not available", 409);
  }

  if (
    !(payment.expiresAt instanceof Date) ||
    !Number.isFinite(payment.expiresAt.getTime())
  ) {
    fail("Invalid payment expiration", 409);
  }
}

// ========================================
// CREATE AND LINK PAYMENT ATOMICALLY
// ========================================

async function preparePaymentAttempt(
  userId,
  orderId,
  configuredEngine
) {
  for (
    let attempt = 1;
    attempt <= MAX_TRANSACTION_ATTEMPTS;
    attempt++
  ) {
    const dbSession = await mongoose.startSession();

    let result;

    try {
      await dbSession.withTransaction(async () => {
        const order = await getPayableOrder(
          userId,
          orderId,
          dbSession
        );

        let payment = await Payment.findOne({
          order: order._id,
          status: {
            $in: ACTIVE_PAYMENT_STATUSES,
          },
        }).session(dbSession);

        // Validate the previously linked attempt
        // before creating a replacement.

        if (order.payment) {
          const previousPayment =
            await Payment.findOne({
              _id: order.payment,
              order: order._id,
              user: order.user,
            }).session(dbSession);

          if (!previousPayment) {
            fail("Linked payment record not found", 409);
          }

          if (
            ["SUCCESS", "REFUNDED"].includes(
              previousPayment.status
            )
          ) {
            fail("Order payment requires reconciliation", 409);
          }

          if (
            payment &&
            String(payment._id) !==
              String(previousPayment._id)
          ) {
            fail("Conflicting payment attempts detected", 409);
          }

          // Only replace an attempt after Stripe
          // expiration has been processed.

          if (
            !payment &&
            (
              !(previousPayment.status === "EXPIRED" ||
                (previousPayment.status === "FAILED" &&
                  previousPayment.failureCode === "VERIFIED_TEST_REQUEST_REJECTED" &&
                  !previousPayment.stripeSessionId &&
                  !previousPayment.stripePaymentIntentId)) ||
              order.paymentStatus !== "FAILED"
            )
          ) {
            fail(
              "Previous payment requires reconciliation",
              409
            );
          }
        }

        // Create a new payment attempt only when
        // no active attempt exists.

        if (!payment) {
          const createdPayments = await Payment.create(
            [
              {
                order: order._id,
                user: order.user,
                provider: "STRIPE",
                amount: toPaise(order.totalAmount),
                currency: "INR",
                status: "PENDING",
                livemode: false,

                paymentEngine: configuredEngine,
                expiresAt: createPaymentExpiration(),
              },
            ],
            {
              session: dbSession,
            }
          );

          payment = createdPayments[0];
        }

        validatePayment(order, payment);

        // Link payment and order in the same
        // MongoDB transaction.

        order.payment = payment._id;
        order.paymentProvider = "STRIPE";
        order.paymentStatus = "PENDING";
        order.paymentExpiresAt = payment.expiresAt;

        await order.save({
          session: dbSession,
        });

        result = {
          order: order.toObject(),
          payment: payment.toObject(),
        };
      });

      return result;
    } catch (error) {
      // Another request may have created the
      // active payment attempt concurrently.

      if (
        error.code === 11000 &&
        attempt < MAX_TRANSACTION_ATTEMPTS
      ) {
        continue;
      }

      if (error.code === 11000) {
        fail(
          "Concurrent payment request. Please retry.",
          409
        );
      }

      throw error;
    } finally {
      await dbSession.endSession();
    }
  }

  fail("Unable to prepare payment attempt", 409);
}

// ========================================
// VALIDATE STRIPE CHECKOUT SESSION
// ========================================

function validateCheckoutSession(
  order,
  payment,
  session
) {
  if (
    !session ||
    session.livemode !== false ||
    session.mode !== "payment" ||
    typeof session.id !== "string" ||
    !session.id.startsWith("cs_test_")
  ) {
    fail("Invalid Stripe Checkout response", 502);
  }

  if (
    payment.stripeSessionId &&
    payment.stripeSessionId !== session.id
  ) {
    fail("Stripe session ID mismatch", 409);
  }

  const metadata = session.metadata || {};

  if (
    session.client_reference_id !== String(order._id) ||
    metadata.application !== "ReserveDine" ||
    (metadata.paymentEngine !== undefined &&
      metadata.paymentEngine !== "NODE") ||
    metadata.orderId !== String(order._id) ||
    metadata.paymentId !== String(payment._id) ||
    metadata.userId !== String(order.user) ||
    metadata.orderNumber !== order.orderNumber
  ) {
    fail("Stripe Checkout reference mismatch", 502);
  }

  if (
    session.amount_total !== payment.amount ||
    session.currency !== "inr"
  ) {
    fail("Stripe Checkout amount mismatch", 502);
  }

  if (
    session.status !== "open" ||
    session.payment_status !== "unpaid"
  ) {
    fail(
      "Payment session is closed or awaiting verification",
      409
    );
  }

  if (
    !Number.isSafeInteger(session.expires_at) ||
    session.expires_at <= Math.floor(Date.now() / 1000)
  ) {
    fail("Stripe Checkout session has expired", 409);
  }

  // Legacy MongoDB timestamps may contain milliseconds.
  // Stripe stores expiration as whole Unix seconds.
  if (session.expires_at !== Math.floor(payment.expiresAt.getTime() / 1000)) {
    fail("Stripe Checkout expiration mismatch", 502);
  }

  if (
    typeof session.url !== "string" ||
    !session.url
  ) {
    fail("Stripe Checkout URL is missing", 502);
  }

  let checkoutUrl;

  try {
    checkoutUrl = new URL(session.url);
  } catch {
    fail("Invalid Stripe Checkout URL", 502);
  }

  if (
    checkoutUrl.protocol !== "https:" ||
    checkoutUrl.hostname !== "checkout.stripe.com" ||
    checkoutUrl.username || checkoutUrl.password || checkoutUrl.port
  ) {
    fail("Untrusted Stripe Checkout URL", 502);
  }
}

// ========================================
// FORMAT CHECKOUT RESPONSE
// ========================================

function checkoutResponse(order, payment, session) {
  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    paymentId: payment._id,
    paymentReference: payment.paymentReference,
    sessionId: session.id,
    checkoutUrl: session.url,
    amount: payment.amount / 100,
    currency: payment.currency,
    expiresAt: new Date(session.expires_at * 1000),
  };
}

// ========================================
// VERIFY CURRENT PAYMENT STATE
// ========================================

async function verifyCurrentPayment(order, payment) {
  const currentOrder = await Order.findOne({
    _id: order._id,
    user: order.user,
    payment: payment._id,
    status: "PLACED",
    paymentMethod: "ONLINE",
    paymentProvider: "STRIPE",
    paymentStatus: "PENDING",
  }).lean();

  if (!currentOrder) {
    fail(
      "Order payment state changed. Please refresh.",
      409
    );
  }

  const currentPayment = await Payment.findOne({
    _id: payment._id,
    order: order._id,
    status: "PENDING",
  }).lean();

  if (!currentPayment) {
    fail(
      "Payment state changed. Please refresh.",
      409
    );
  }

  return currentPayment;
}

// ========================================
// CREATE STRIPE CHECKOUT SESSION
// ========================================

async function createCheckoutSession(userId, orderId) {
  const configuredEngine = getConfiguredEngine();
  const frontendUrl = getFrontendUrl();

  const { order, payment } =
    await preparePaymentAttempt(
      userId,
      orderId,
      configuredEngine
    );

  if (getAttemptEngine(payment) === "JAVA") {
    return createJavaCheckout(order, payment);
  }

  // Reuse an existing Stripe Checkout Session.

  if (payment.stripeSessionId) {
    const existingSession =
      await stripe.checkout.sessions.retrieve(
        payment.stripeSessionId
      );

    validateCheckoutSession(
      order,
      payment,
      existingSession
    );

    const currentPayment =
      await verifyCurrentPayment(order, payment);

    return checkoutResponse(
      order,
      currentPayment,
      existingSession
    );
  }

  // Stripe requires Checkout expiration to be
  // at least 30 minutes in the future.

  const expiresAt = Math.floor(
    payment.expiresAt.getTime() / 1000
  );

  if (
    expiresAt <=
    Math.floor(Date.now() / 1000) + 31 * 60
  ) {
    fail(
      "Payment attempt requires reconciliation before retrying",
      409
    );
  }

  // Explicit application metadata allows the
  // webhook to identify ReserveDine payments.

  const metadata = {
    application: "ReserveDine",
    orderId: String(order._id),
    paymentId: String(payment._id),
    userId: String(order.user),
    orderNumber: order.orderNumber,
  };

  // Stripe API calls remain outside the
  // MongoDB transaction.

  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",

      allowed_payment_method_types: ["card"],
      client_reference_id: String(order._id),

      line_items: [
        {
          price_data: {
            currency: "inr",

            product_data: {
              name: `ReserveDine - ${order.orderNumber}`,
            },

            unit_amount: payment.amount,
          },

          quantity: 1,
        },
      ],

      metadata,

      payment_intent_data: {
        metadata,
      },

      success_url:
        `${frontendUrl}/#/payment-success` +
        `?orderId=${order._id}` +
        "&session_id={CHECKOUT_SESSION_ID}",

      cancel_url:
        `${frontendUrl}/#/payment-cancelled` +
        `?orderId=${order._id}`,

      expires_at: expiresAt,
    },
    {
      // Repeated requests for the same payment
      // attempt reuse the same idempotency key.

      idempotencyKey:
        `reservedine-checkout-${payment.idempotencyKey}`,
    }
  );

  validateCheckoutSession(
    order,
    payment,
    session
  );

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id;

  // Store Stripe transaction references without
  // overwriting a completed payment.

  const updatedPayment = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      order: order._id,
      status: "PENDING",

      $or: [
        { stripeSessionId: null },
        { stripeSessionId: session.id },
      ],
    },
    {
      $set: {
        stripeSessionId: session.id,

        ...(paymentIntentId
          ? {
              stripePaymentIntentId: paymentIntentId,
            }
          : {}),
      },
    },
    {
      new: true,
      runValidators: true,
    }
  );

  if (!updatedPayment) {
    fail(
      "Payment state changed. Refresh the order.",
      409
    );
  }

  await verifyCurrentPayment(order, updatedPayment);

  return checkoutResponse(
    order,
    updatedPayment,
    session
  );
}

// ========================================
// JAVA CHECKOUT (LOCAL SANDBOX ONLY)
// ========================================

function validateJavaCheckoutSession(order, payment, session, transactionId) {
  const metadata = session?.metadata || {};

  if (!session ||
      session.livemode !== false ||
      session.mode !== "payment" ||
      typeof session.id !== "string" ||
      !session.id.startsWith("cs_test_") ||
      (payment.stripeSessionId && payment.stripeSessionId !== session.id) ||
      session.client_reference_id !== transactionId ||
      metadata.application !== "ReserveDine" ||
      metadata.paymentEngine !== "JAVA" ||
      metadata.transactionId !== transactionId ||
      metadata.orderId !== String(order._id) ||
      metadata.paymentId !== String(payment._id) ||
      metadata.userId !== String(order.user) ||
      session.amount_total !== payment.amount ||
      session.currency !== "inr" ||
      session.expires_at * 1000 !== payment.expiresAt.getTime()) {
    fail("Java Stripe Checkout verification failed", 502);
  }

  if (session.status !== "open" ||
      session.payment_status !== "unpaid" ||
      session.expires_at <= Math.floor(Date.now() / 1000)) {
    fail("Payment session is closed or awaiting verification", 409);
  }

  let url;
  try {
    url = new URL(session.url);
  } catch {
    fail("Invalid Stripe Checkout URL", 502);
  }

  if (url.protocol !== "https:" ||
      url.hostname !== "checkout.stripe.com" ||
      url.username || url.password || url.port) {
    fail("Untrusted Stripe Checkout URL", 502);
  }
}

async function createJavaCheckout(order, payment) {
  assertEngineAvailable("JAVA");

  const expiresAt = payment.expiresAt.toISOString();

  // Reusing the same attempt and stable key prevents duplicate Java transactions.
  const transaction = await javaPayment.createTransaction({
    paymentAttemptId: String(payment._id),
    idempotencyKey: payment.idempotencyKey,
    orderId: String(order._id),
    userId: String(order.user),
    amount: payment.amount / 100,
    currency: payment.currency,
    expiresAt,
  });

  if (payment.javaTransactionId &&
      payment.javaTransactionId !== transaction.transactionId) {
    fail("Java transaction reference mismatch", 409);
  }

  const linked = await Payment.findOneAndUpdate({
    _id: payment._id,
    order: order._id,
    user: order.user,
    paymentEngine: "JAVA",
    status: "PENDING",
    $or: [{ javaTransactionId: null }, { javaTransactionId: transaction.transactionId }],
  }, {
    $set: { javaTransactionId: transaction.transactionId }
  }, { new: true, runValidators: true });

  if (!linked) fail("Payment state changed. Please refresh.", 409);

  if (!["CREATED", "INITIATED"].includes(transaction.status)) {
    // The status API will reconcile the existing attempt. Never start another payment.
    fail("Java payment requires status verification. Refresh the order.", 409);
  }

  await verifyCurrentPayment(order, linked);

  if (linked.stripeSessionId && transaction.stripeSessionId &&
      linked.stripeSessionId !== transaction.stripeSessionId) {
    fail("Stripe session reference mismatch", 409);
  }

  let sessionId = linked.stripeSessionId || transaction.stripeSessionId;
  if (!sessionId) {
    if (payment.expiresAt.getTime() <= Date.now() + 31 * 60 * 1000) {
      fail("Payment attempt requires reconciliation before retrying", 409);
    }

    const checkout = await javaPayment.initiateCheckout(transaction.transactionId, expiresAt);
    sessionId = checkout.stripeSessionId;
  }

  if (typeof sessionId !== "string" || !sessionId.startsWith("cs_test_")) {
    fail("Expected a Stripe test session", 502);
  }

  // Verify the real session against our configured sandbox account,
  // as demonstrated by the successful Module 10 integration test.
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (!session || session.id !== sessionId) {
    fail("Stripe session reference mismatch", 502);
  }
  validateJavaCheckoutSession(order, linked, session, transaction.transactionId);

  const updated = await Payment.findOneAndUpdate({
    _id: payment._id,
    order: order._id,
    user: order.user,
    paymentEngine: "JAVA",
    status: "PENDING",
    javaTransactionId: transaction.transactionId,
    $or: [{ stripeSessionId: null }, { stripeSessionId: session.id }],
  }, {
    $set: { stripeSessionId: session.id }
  }, { new: true, runValidators: true });

  if (!updated) fail("Payment state changed. Please refresh.", 409);

  await verifyCurrentPayment(order, updated);
  return checkoutResponse(order, updated, session);
}

// ========================================
// GET CUSTOMER PAYMENT STATUS
// ========================================

const STATUS_FIELDS =
  "paymentReference status amount currency paidAt expiresAt paymentEngine javaTransactionId";

async function loadOwnedPayment(userId, orderId) {
  const order = await Order.findOne({ _id: orderId, user: userId }).lean();
  if (!order) fail("Order not found", 404);

  const payment = order.payment
    ? await Payment.findOne({
        _id: order.payment,
        order: order._id,
        user: userId,
      }).select(STATUS_FIELDS).lean()
    : null;

  return { order, payment };
}

async function getPaymentStatus(userId, orderId) {
  if (!userId) fail("Authentication required", 401);
  if (!isValidId(orderId)) fail("Invalid order ID");

  let { order, payment } = await loadOwnedPayment(userId, orderId);

  // Status synchronization is restricted to the authenticated user's current
  // Java attempt. Even if new Java checkouts are disabled, existing sandbox
  // attempts may still be reconciled.
  if (isJavaSandbox() &&
      payment?.paymentEngine === "JAVA" &&
      ["PENDING", "PROCESSING"].includes(payment.status) &&
      payment.javaTransactionId &&
      order.paymentStatus === "PENDING") {
    try {
      const result = await syncJavaPayment(String(payment._id));
      if (result.result === "REQUIRES_RECONCILIATION") {
        console.warn("Java payment requires reconciliation", {
          paymentId: String(payment._id),
        });
      }
    } catch (error) {
      // Preserve the last verified state if Java is unavailable or verification
      // fails. Never mark an order paid because a redirect or polling call happened.
      console.warn("Java payment status refresh failed", {
        paymentId: String(payment._id),
        errorType: error.name,
        statusCode: error.statusCode,
      });
    }

    // Reload committed state after synchronization, including concurrent updates.
    ({ order, payment } = await loadOwnedPayment(userId, orderId));
  }

  // Preserve the original public response shape; do not expose internal IDs.
  const publicPayment = payment ? {
    _id: payment._id,
    paymentReference: payment.paymentReference,
    status: payment.status,
    amount: payment.amount,
    currency: payment.currency,
    paidAt: payment.paidAt,
    expiresAt: payment.expiresAt,
  } : null;

  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    orderStatus: order.status,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    totalAmount: order.totalAmount,
    currency: order.currency,
    paidAt: order.paidAt,
    payment: publicPayment,
  };
}

// ========================================
// EXPORT PAYMENT SERVICES
// ========================================

module.exports = {
  createCheckoutSession,
  getPaymentStatus,
};

