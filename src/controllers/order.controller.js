
// src/controllers/order.controller.js

const mongoose = require("mongoose");
const Order = require("../models/Order");

const {
  createOrder,
  calculateOrder,
} = require("../services/order.service");

// ========================================
// EXTRACT AUTHENTICATED USER ID
// ========================================

const getUserId = (req) => {
  return (
    req.user?.userId ||
    req.user?.id ||
    req.user?._id ||
    null
  );
};

// ========================================
// COMMON ERROR HANDLER
// ========================================

const handleError = (res, error) => {
  if (error.name === "ValidationError") {
    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }

  if (error.name === "CastError") {
    return res.status(400).json({
      success: false,
      message: "Invalid ID",
    });
  }

  if (
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode <= 599
  ) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
    });
  }

  // Avoid logging sensitive order request details.
  console.error("Order controller error:", {
    name: error.name,
    code: error.code,
  });

  return res.status(500).json({
    success: false,
    message: "Something went wrong. Please try again.",
  });
};

// ========================================
// PREVIEW ORDER TOTALS
// ========================================

const previewOrder = async (req, res) => {
  try {
    const { items, orderType } = req.body || {};

    const summary = calculateOrder(
      items,
      orderType
    );

    return res.status(200).json({
      success: true,
      message: "Order summary calculated successfully",
      data: summary,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// ========================================
// PLACE ORDER WITH IDEMPOTENCY
// ========================================

const placeOrder = async (req, res) => {
  // Prevent caching of checkout responses.
  res.set("Cache-Control", "no-store");

  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    // Read the checkout request identifier.
    // Express header lookup is case-insensitive.
    const idempotencyKey = req.get(
      "Idempotency-Key"
    );

    if (
      typeof idempotencyKey !== "string" ||
      !idempotencyKey.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Idempotency key is required",
      });
    }

    // The service validates the UUID,
    // generates the request fingerprint,
    // and handles duplicate requests.
    const { order, reused } = await createOrder(
      userId,
      req.body || {},
      idempotencyKey
    );

    // Existing checkout request: 200 OK.
    // Newly created order: 201 Created.
    const statusCode = reused ? 200 : 201;

    return res.status(statusCode).json({
      success: true,

      message: reused
        ? "Existing order retrieved successfully"
        : "Order placed successfully",

      reused,

      data: order,
    });

  } catch (error) {
    return handleError(res, error);
  }
};

// ========================================
// GET LOGGED-IN CUSTOMER'S ORDERS
// ========================================

const getMyOrders = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const page = Math.max(
      1,
      Math.min(
        10000,
        parseInt(req.query.page, 10) || 1
      )
    );

    const limit = Math.min(
      50,
      Math.max(
        1,
        parseInt(req.query.limit, 10) || 10
      )
    );

    const filter = {
      user: userId,
    };

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({
          createdAt: -1,
          _id: -1,
        })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),

      Order.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,

      data: orders,

      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });

  } catch (error) {
    return handleError(res, error);
  }
};

// ========================================
// GET INDIVIDUAL CUSTOMER ORDER
// ========================================

const getOrderById = async (req, res) => {
  try {
    const userId = getUserId(req);
    const { id } = req.params;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await Order.findOne({
      _id: id,
      user: userId,
    }).lean();

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: order,
    });

  } catch (error) {
    return handleError(res, error);
  }
};

// ========================================
// CANCEL CUSTOMER'S ORDER
// ========================================

const cancelOrder = async (req, res) => {
  try {
    const userId = getUserId(req);
    const { id } = req.params;
    const { reason = "" } = req.body || {};

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    if (
      typeof reason !== "string" ||
      reason.length > 500
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid cancellation reason",
      });
    }

    // Only pending cash orders in PLACED status
    // can be cancelled directly by customers.
    const order = await Order.findOneAndUpdate(
      {
        _id: id,
        user: userId,
        status: "PLACED",
        paymentMethod: "CASH",
        paymentStatus: "PENDING",
      },
      {
        $set: {
          status: "CANCELLED",
          cancellationReason: reason.trim(),
          cancelledAt: new Date(),
        },
      },
      {
        returnDocument: "after",
        runValidators: true,
      }
    );

    if (!order) {
      const existingOrder = await Order.exists({
        _id: id,
        user: userId,
      });

      return res
        .status(existingOrder ? 409 : 404)
        .json({
          success: false,

          message: existingOrder
            ? "This order cannot be cancelled"
            : "Order not found",
        });
    }

    return res.status(200).json({
      success: true,
      message: "Order cancelled successfully",
      data: order,
    });

  } catch (error) {
    return handleError(res, error);
  }
};

// ========================================
// EXPORT CONTROLLERS
// ========================================

module.exports = {
  previewOrder,
  placeOrder,
  getMyOrders,
  getOrderById,
  cancelOrder,
};
