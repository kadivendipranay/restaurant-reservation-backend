
const express = require("express");
const router = express.Router();

const authMiddleware = require("../middlewares/auth.middleware");
const roleMiddleware = require("../middlewares/role.middleware");

const {
  previewOrder,
  placeOrder,
  getMyOrders,
  getOrderById,
  cancelOrder,
} = require("../controllers/order.controller");

const adminOrderController = require(
  "../controllers/adminOrder.controller"
);

// All order routes require authentication
router.use(authMiddleware);

// Role-based authorization
const requireAdmin = roleMiddleware("ADMIN");
const requireUser = roleMiddleware("USER");

// ========================================
// ADMIN ORDER OPERATIONS
// ========================================

// Get all customer orders
router.get(
  "/admin/all",
  requireAdmin,
  adminOrderController.listOrders
);

// Get order statistics
router.get(
  "/admin/stats",
  requireAdmin,
  adminOrderController.getStats
);

// Update order status
router.patch(
  "/admin/:id/status",
  requireAdmin,
  adminOrderController.updateStatus
);

// Cancel customer order
router.patch(
  "/admin/:id/cancel",
  requireAdmin,
  adminOrderController.cancelOrder
);

// Record cash payment
router.patch(
  "/admin/:id/payment",
  requireAdmin,
  adminOrderController.collectPayment
);

// ========================================
// CUSTOMER ORDER OPERATIONS
// ========================================

// Preview order totals
router.post(
  "/preview",
  requireUser,
  previewOrder
);

// Place a new order
router.post(
  "/",
  requireUser,
  placeOrder
);

// Get customer's order history
router.get(
  "/my-orders",
  requireUser,
  getMyOrders
);

// Get individual order details
router.get(
  "/:id",
  requireUser,
  getOrderById
);

// Cancel customer's own order
router.patch(
  "/:id/cancel",
  requireUser,
  cancelOrder
);

module.exports = router;
