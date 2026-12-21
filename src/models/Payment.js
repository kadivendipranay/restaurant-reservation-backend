
// src/models/Payment.js

const mongoose = require("mongoose");
const { randomUUID } = require("crypto");

// ========================================
// PAYMENT CONFIGURATION
// ========================================

const PAYMENT_ENGINES = ["NODE", "JAVA"];

const PAYMENT_STATUSES = [
  "PENDING",
  "PROCESSING",
  "SUCCESS",
  "FAILED",
  "EXPIRED",
  "REFUNDED",
];

// ========================================
// PAYMENT SCHEMA
// ========================================

const paymentSchema = new mongoose.Schema(
  {
    paymentReference: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      default: () =>
        `PAY-${randomUUID().toUpperCase()}`,
    },

    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      immutable: true,
    },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    provider: {
      type: String,
      enum: ["STRIPE"],
      default: "STRIPE",
      immutable: true,
    },

    // ========================================
    // MICROSERVICE INTEGRATION
    // ========================================

    // Identifies which backend manages the
    // payment attempt.
    paymentEngine: {
      type: String,
      enum: PAYMENT_ENGINES,
      default: "NODE",
      required: true,
      immutable: true,
    },

    // Reference to Java MySQL transaction.
    javaTransactionId: {
      type: String,
      trim: true,
      maxlength: 50,
      default: null,
      match: [
        /^TXN-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        "Invalid Java transaction ID",
      ],
    },

    // ========================================
    // PAYMENT AMOUNT
    // ========================================

    // Amount in smallest currency unit (paise).
    amount: {
      type: Number,
      required: true,
      min: 1,
      immutable: true,
      validate: {
        validator: Number.isSafeInteger,
        message: "Payment amount must be an integer",
      },
    },

    currency: {
      type: String,
      enum: ["INR"],
      default: "INR",
      immutable: true,
    },

    // ========================================
    // PAYMENT LIFECYCLE
    // ========================================

    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "PENDING",
      required: true,
    },

    stripeSessionId: {
      type: String,
      trim: true,
    },

    stripePaymentIntentId: {
      type: String,
      trim: true,
    },

    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      default: () => randomUUID(),
    },

    // ========================================
    // FAILURE INFORMATION
    // ========================================

    failureCode: {
      type: String,
      default: "",
      maxlength: 100,
    },

    failureMessage: {
      type: String,
      default: "",
      maxlength: 500,
    },

    // ========================================
    // PAYMENT TIMESTAMPS
    // ========================================

    paidAt: {
      type: Date,
      default: null,
    },

    expiresAt: {
      type: Date,
      default: null,
    },

    refundedAt: {
      type: Date,
      default: null,
    },

    livemode: {
      type: Boolean,
      default: false,
      immutable: true,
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

// Order payment history
paymentSchema.index({
  order: 1,
  createdAt: -1,
});

// Customer payment history
paymentSchema.index({
  user: 1,
  createdAt: -1,
});

// Payment status filtering
paymentSchema.index({
  status: 1,
  createdAt: -1,
});

// Unique Java microservice transaction
paymentSchema.index(
  { javaTransactionId: 1 },
  {
    unique: true,
    name: "unique_java_transaction_id",
    partialFilterExpression: {
      javaTransactionId: {
        $type: "string",
      },
    },
  }
);

// Payment engine and status filtering
paymentSchema.index({
  paymentEngine: 1,
  status: 1,
  createdAt: -1,
});

// Unique Stripe Checkout Session
paymentSchema.index(
  { stripeSessionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      stripeSessionId: {
        $type: "string",
      },
    },
  }
);

// Unique Stripe Payment Intent
paymentSchema.index(
  { stripePaymentIntentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      stripePaymentIntentId: {
        $type: "string",
      },
    },
  }
);

// Prevent multiple active payment attempts
paymentSchema.index(
  { order: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: {
        $in: [
          "PENDING",
          "PROCESSING",
          "SUCCESS",
        ],
      },
    },
  }
);

// ========================================
// EXPORT MODEL
// ========================================

module.exports = mongoose.model(
  "Payment",
  paymentSchema
);
