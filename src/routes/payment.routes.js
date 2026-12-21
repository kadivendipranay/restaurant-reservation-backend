//payment.routes.js
const express = require("express");

const authMiddleware = require(
  "../middlewares/auth.middleware"
);

const roleMiddleware = require(
  "../middlewares/role.middleware"
);

const {
  createCheckoutSession,
  getPaymentStatus,
} = require("../controllers/payment.controller");

const router = express.Router();

// ========================================
// AUTHENTICATION AND AUTHORIZATION
// ========================================

router.use(authMiddleware);

const requireUser = roleMiddleware("USER");

// ========================================
// CUSTOMER PAYMENT ROUTES
// ========================================

// Create or reuse a Stripe Checkout Session.
router.post(
  "/checkout",
  requireUser,
  createCheckoutSession
);

// Retrieve the customer's payment status.
router.get(
  "/status/:orderId",
  requireUser,
  getPaymentStatus
);

// ========================================
// EXPORT ROUTER
// ========================================

module.exports = router;
