
// src/models/Order.js

const mongoose = require("mongoose");
const { randomUUID } = require("crypto");

// ========================================
// ORDER CONFIGURATION
// ========================================

const ORDER_TYPES = [
  "DINE_IN",
  "TAKEAWAY",
  "DELIVERY",
];

const ORDER_STATUSES = [
  "PLACED",
  "CONFIRMED",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
  "CANCELLED",
];

const PAYMENT_METHODS = [
  "CASH",
  "ONLINE",
];

const PAYMENT_STATUSES = [
  "PENDING",
  "PAID",
  "FAILED",
  "REFUNDED",
];

const PAYMENT_PROVIDERS = [
  "CASH",
  "STRIPE",
];

const isValidAmount = (value) =>
  Number.isFinite(value) && value >= 0;

const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;

// ========================================
// ORDER ITEM SCHEMA
// ========================================

const orderItemSchema = new mongoose.Schema(
  {
    foodId: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },

    name: {
      type: String,
      required: true,
      trim: true,
    },

    image: {
      type: String,
      default: "",
    },

    price: {
      type: Number,
      required: true,
      min: 0,
      validate: isValidAmount,
    },

    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: 99,
      validate: Number.isInteger,
    },

    itemTotal: {
      type: Number,
      required: true,
      min: 0,
      validate: isValidAmount,
    },
  },
  {
    _id: false,
  }
);

// ========================================
// MAIN ORDER SCHEMA
// ========================================

const orderSchema = new mongoose.Schema(
  {
    // Order identification
    orderNumber: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      default: () => `RD-${randomUUID().toUpperCase()}`,
    },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    // ========================================
    // ORDER IDEMPOTENCY
    // ========================================

    // Unique checkout request identifier.
    // Optional for compatibility with existing orders.
    idempotencyKey: {
      type: String,
      trim: true,
      lowercase: true,
      immutable: true,
      select: false,
      match: [
        IDEMPOTENCY_KEY_PATTERN,
        "Invalid order idempotency key",
      ],
      required: function () {
        return Boolean(this.requestFingerprint);
      },
    },

    // SHA-256 hash of the normalized order request.
    requestFingerprint: {
      type: String,
      immutable: true,
      select: false,
      match: [
        FINGERPRINT_PATTERN,
        "Invalid order request fingerprint",
      ],
      required: function () {
        return Boolean(this.idempotencyKey);
      },
    },

    // Ordered food items
    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items) =>
          Array.isArray(items) &&
          items.length > 0 &&
          items.length <= 100,
        message:
          "Order must contain between 1 and 100 items",
      },
    },

    // Order type
    orderType: {
      type: String,
      enum: ORDER_TYPES,
      required: true,
    },

    // ========================================
    // CUSTOMER DETAILS
    // ========================================

    customerName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },

    phone: {
      type: String,
      required: true,
      trim: true,
      match: /^[6-9]\d{9}$/,
    },

    deliveryAddress: {
      type: String,
      trim: true,
      maxlength: 500,
      required: function () {
        return this.orderType === "DELIVERY";
      },
    },

    pincode: {
      type: String,
      trim: true,
      match: /^[1-9]\d{5}$/,
      required: function () {
        return this.orderType === "DELIVERY";
      },
    },

    // ========================================
    // ORDER PRICING
    // ========================================

    subtotal: {
      type: Number,
      required: true,
      min: 0,
      validate: isValidAmount,
    },

    tax: {
      type: Number,
      default: 0,
      min: 0,
      validate: isValidAmount,
    },

    deliveryCharge: {
      type: Number,
      default: 0,
      min: 0,
      validate: isValidAmount,
    },

    totalAmount: {
      type: Number,
      required: true,
      min: 0,
      validate: isValidAmount,
    },

    currency: {
      type: String,
      enum: ["INR"],
      default: "INR",
    },

    // ========================================
    // ORDER LIFECYCLE
    // ========================================

    status: {
      type: String,
      enum: ORDER_STATUSES,
      default: "PLACED",
      index: true,
    },

    // ========================================
    // PAYMENT INFORMATION
    // ========================================

    paymentMethod: {
      type: String,
      enum: PAYMENT_METHODS,
      default: "CASH",
    },

    paymentProvider: {
      type: String,
      enum: PAYMENT_PROVIDERS,
      default: function () {
        return this.paymentMethod === "ONLINE"
          ? "STRIPE"
          : "CASH";
      },
    },

    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "PENDING",
    },

    // Current payment transaction reference
    payment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },

    // Stripe Checkout expiration timestamp
    paymentExpiresAt: {
      type: Date,
      default: null,
    },

    // Verified payment or cash collection time
    paidAt: {
      type: Date,
      default: null,
    },

    // ========================================
    // CANCELLATION AND COMPLETION
    // ========================================

    cancellationReason: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    specialInstructions: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// ========================================
// DATABASE INDEXES
// ========================================

// Prevent duplicate checkout requests
// for the same authenticated customer.
//
// Partial index preserves compatibility
// with older orders without idempotency keys.
orderSchema.index(
  {
    user: 1,
    idempotencyKey: 1,
  },
  {
    unique: true,
    name: "unique_user_order_idempotency",
    partialFilterExpression: {
      idempotencyKey: {
        $type: "string",
      },
    },
  }
);

// Customer order history
orderSchema.index({
  user: 1,
  createdAt: -1,
});

// Order status filtering
orderSchema.index({
  status: 1,
  createdAt: -1,
});

// Admin order listing
orderSchema.index({
  createdAt: -1,
  _id: -1,
});

// Admin payment filtering
orderSchema.index({
  paymentStatus: 1,
  createdAt: -1,
});

// Online payment status filtering
orderSchema.index({
  paymentMethod: 1,
  paymentStatus: 1,
  createdAt: -1,
});

// ========================================
// EXPORT MODEL
// ========================================

module.exports = mongoose.model(
  "Order",
  orderSchema
);
