
const mongoose = require("mongoose");
const { randomUUID } = require("crypto");

const paymentSchema = new mongoose.Schema(
  {
    paymentReference: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      default: () => `PAY-${randomUUID().toUpperCase()}`,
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

    // Amount in smallest currency unit (paise)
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

    status: {
      type: String,
      enum: [
        "PENDING",
        "PROCESSING",
        "SUCCESS",
        "FAILED",
        "EXPIRED",
        "REFUNDED",
      ],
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

// Unique Stripe Checkout Session
paymentSchema.index(
  { stripeSessionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      stripeSessionId: { $type: "string" },
    },
  }
);

// Unique Stripe Payment Intent
paymentSchema.index(
  { stripePaymentIntentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      stripePaymentIntentId: { $type: "string" },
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
        $in: ["PENDING", "PROCESSING", "SUCCESS"],
      },
    },
  }
);

module.exports = mongoose.model(
  "Payment",
  paymentSchema
);
