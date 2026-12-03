
const paymentService = require(
  "../services/payment.service"
);

// ========================================
// CONFIGURATION
// ========================================

const IS_PRODUCTION =
  process.env.NODE_ENV === "production";

// ========================================
// VALIDATION HELPERS
// ========================================

const isValidId = (id) =>
  typeof id === "string" &&
  /^[a-f0-9]{24}$/i.test(id);

const getUserId = (req) =>
  req.user?.userId ||
  req.user?.id ||
  req.user?._id ||
  null;

const isStripeError = (error) =>
  typeof error?.type === "string" &&
  error.type.startsWith("Stripe");

// ========================================
// STANDARD ERROR RESPONSE
// ========================================

function sendError(res, statusCode, message) {
  return res.status(statusCode).json({
    success: false,
    message,
  });
}

// ========================================
// STRIPE ERROR HANDLING
// ========================================

function handleStripeError(res, error) {
  const errorDetails = {
    name: error.name,
    type: error.type,
    code: error.code,
    param: error.param,
    statusCode: error.statusCode,
    requestId: error.requestId,
  };

  // Detailed debugging information is available
  // in development only.

  if (!IS_PRODUCTION) {
    errorDetails.message = String(
      error.message || "Unknown Stripe error"
    ).replace(
      /\b(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+|\bwhsec_[A-Za-z0-9]+/g,
      "[REDACTED]"
    );
  }

  console.error(
    "Stripe payment service error:",
    errorDetails
  );

  // Never expose internal Stripe error details
  // directly to the customer.

  if (
    error.type === "StripeConnectionError" ||
    error.type === "StripeRateLimitError"
  ) {
    return sendError(
      res,
      503,
      "Payment service is temporarily unavailable. Please try again."
    );
  }

  if (error.type === "StripeIdempotencyError") {
    return sendError(
      res,
      409,
      "Payment request requires verification. Please refresh and retry."
    );
  }

  return sendError(
    res,
    502,
    "Unable to process payment request. Please try again."
  );
}

// ========================================
// GENERAL ERROR HANDLING
// ========================================

function handleError(res, error) {
  // Handle Stripe errors separately.

  if (isStripeError(error)) {
    return handleStripeError(res, error);
  }

  // Mongoose validation errors.

  if (error.name === "ValidationError") {
    return sendError(
      res,
      400,
      "Invalid payment data"
    );
  }

  // Invalid MongoDB ObjectId.

  if (error.name === "CastError") {
    return sendError(
      res,
      400,
      "Invalid ID"
    );
  }

  // MongoDB duplicate key error.

  if (error.code === 11000) {
    return sendError(
      res,
      409,
      "Conflicting payment request. Please refresh and retry."
    );
  }

  // Expected service-level errors.

  if (
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    return sendError(
      res,
      error.statusCode,
      error.message
    );
  }

  // Unexpected internal errors.

  console.error("Payment controller error:", {
    name: error.name,
    code: error.code,
    statusCode: error.statusCode,
    ...(!IS_PRODUCTION
      ? { message: error.message }
      : {}),
  });

  return sendError(
    res,
    500,
    "Unable to process payment request. Please try again."
  );
}

// ========================================
// CREATE STRIPE CHECKOUT SESSION
// ========================================

async function createCheckoutSession(req, res) {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return sendError(
        res,
        401,
        "Authentication required"
      );
    }

    if (!isValidId(String(userId))) {
      return sendError(
        res,
        401,
        "Invalid authenticated user"
      );
    }

    const { orderId } = req.body || {};

    if (!isValidId(orderId)) {
      return sendError(
        res,
        400,
        "Valid order ID is required"
      );
    }

    const data =
      await paymentService.createCheckoutSession(
        String(userId),
        orderId
      );

    res.set("Cache-Control", "no-store");

    return res.status(200).json({
      success: true,
      message:
        "Checkout session created successfully",
      data,
    });
  } catch (error) {
    return handleError(res, error);
  }
}

// ========================================
// GET CUSTOMER PAYMENT STATUS
// ========================================

async function getPaymentStatus(req, res) {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return sendError(
        res,
        401,
        "Authentication required"
      );
    }

    if (!isValidId(String(userId))) {
      return sendError(
        res,
        401,
        "Invalid authenticated user"
      );
    }

    const { orderId } = req.params;

    if (!isValidId(orderId)) {
      return sendError(
        res,
        400,
        "Valid order ID is required"
      );
    }

    const data =
      await paymentService.getPaymentStatus(
        String(userId),
        orderId
      );

    res.set("Cache-Control", "no-store");

    return res.status(200).json({
      success: true,
      message:
        "Payment status retrieved successfully",
      data,
    });
  } catch (error) {
    return handleError(res, error);
  }
}

// ========================================
// EXPORT CONTROLLERS
// ========================================

module.exports = {
  createCheckoutSession,
  getPaymentStatus,
};
