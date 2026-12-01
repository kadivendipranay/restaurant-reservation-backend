
const mongoose = require("mongoose");
const { randomUUID } = require("crypto");

const orderItemSchema = new mongoose.Schema(
  {
    foodId: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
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
    },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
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

    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items) =>
          Array.isArray(items) && items.length > 0,
        message: "Order must contain at least one item",
      },
    },

    orderType: {
      type: String,
      enum: ["DINE_IN", "TAKEAWAY", "DELIVERY"],
      required: true,
    },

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

    subtotal: {
      type: Number,
      required: true,
      min: 0,
    },

    tax: {
      type: Number,
      default: 0,
      min: 0,
    },

    deliveryCharge: {
      type: Number,
      default: 0,
      min: 0,
    },

    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    currency: {
      type: String,
      default: "INR",
    },

    status: {
      type: String,
      enum: [
        "PLACED",
        "CONFIRMED",
        "PREPARING",
        "READY",
        "OUT_FOR_DELIVERY",
        "COMPLETED",
        "CANCELLED",
      ],
      default: "PLACED",
      index: true,
    },

    paymentMethod: {
      type: String,
      enum: ["CASH", "ONLINE"],
      default: "CASH",
    },

    paymentStatus: {
      type: String,
      enum: [
        "PENDING",
        "PAID",
        "FAILED",
        "REFUNDED",
      ],
      default: "PENDING",
    },

    // Payment collection timestamp
    paidAt: {
      type: Date,
      default: null,
    },

    cancellationReason: {
      type: String,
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

// Customer order history
orderSchema.index({ user: 1, createdAt: -1 });

// Order status filtering
orderSchema.index({ status: 1, createdAt: -1 });

// Admin order listing
orderSchema.index({ createdAt: -1, _id: -1 });

// Admin payment filtering
orderSchema.index({
  paymentStatus: 1,
  createdAt: -1,
});

module.exports = mongoose.model("Order", orderSchema);
