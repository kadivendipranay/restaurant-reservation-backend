// src/services/javaPaymentSync.service.js
const mongoose = require("mongoose");
const Payment = require("../models/Payment");
const Order = require("../models/Order");
const javaPayment = require("./javaPayment.client");

const ACTIVE = new Set(["PENDING", "PROCESSING"]);
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const TXN_ID = /^TXN-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TEST_SESSION = /^cs_test_[A-Za-z0-9]+$/;
const INTENT_ID = /^pi_[A-Za-z0-9]+$/;

function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), {
    name: "JavaPaymentSyncError",
    statusCode,
  });
}

function validateEnvironment() {
  if (
    process.env.NODE_ENV === "production" ||
    mongoose.connection.readyState !== 1 ||
    mongoose.connection.name !== "restaurantdb_dev" ||
    !process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")
  ) {
    fail("Java payment synchronization requires the development sandbox", 503);
  }
}

function timestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" && value.endsWith("Z")) {
    return Date.parse(value);
  }
  return NaN;
}

function sameDate(a, b) {
  const first = timestamp(a);
  return Number.isFinite(first) && first === timestamp(b);
}

function validatePayment(payment) {
  if (!payment) fail("Payment attempt not found", 404);

  if (
    payment.paymentEngine !== "JAVA" ||
    payment.provider !== "STRIPE" ||
    payment.livemode !== false ||
    !TXN_ID.test(payment.javaTransactionId || "")
  ) {
    fail("Payment is not a linked Java sandbox attempt");
  }
}

function validateSnapshot(payment, order, transaction) {
  validatePayment(payment);

  if (
    !order ||
    String(order._id) !== String(payment.order) ||
    String(order.user) !== String(payment.user) ||
    String(order.payment) !== String(payment._id) ||
    order.paymentMethod !== "ONLINE" ||
    order.paymentProvider !== "STRIPE" ||
    !Number.isFinite(order.totalAmount) ||
    !Number.isSafeInteger(payment.amount) ||
    payment.amount <= 0 ||
    Math.round(order.totalAmount * 100) !== payment.amount ||
    order.currency !== "INR" ||
    payment.currency !== "INR"
  ) {
    fail("Current order and payment do not match");
  }

  if (
    !transaction ||
    transaction.transactionId !== payment.javaTransactionId ||
    transaction.paymentAttemptId !== String(payment._id) ||
    transaction.idempotencyKey !== payment.idempotencyKey ||
    transaction.orderId !== String(order._id) ||
    transaction.userId !== String(order.user) ||
    transaction.amount !== payment.amount / 100 ||
    transaction.currency !== payment.currency ||
    !sameDate(transaction.expiresAt, payment.expiresAt) ||
    !sameDate(order.paymentExpiresAt, payment.expiresAt)
  ) {
    fail("Java transaction identity, amount or expiration mismatch");
  }

  const sessionId = transaction.stripeSessionId;
  const intentId = transaction.stripePaymentIntentId;

  if (
    (sessionId != null && !TEST_SESSION.test(sessionId)) ||
    (intentId != null && !INTENT_ID.test(intentId)) ||
    (payment.stripeSessionId && payment.stripeSessionId !== sessionId) ||
    (payment.stripePaymentIntentId && payment.stripePaymentIntentId !== intentId)
  ) {
    fail("Stripe payment reference mismatch");
  }
}

function result(code, payment, order, transaction) {
  return {
    result: code,
    paymentId: String(payment._id),
    orderId: String(order._id),
    transactionId: transaction.transactionId,
    javaStatus: transaction.status,
    paymentStatus: payment.status,
    orderPaymentStatus: order.paymentStatus,
  };
}

// Internal use only. Never accept payment status from a browser request.
async function syncJavaPayment(paymentId) {
  validateEnvironment();

  if (typeof paymentId !== "string" || !OBJECT_ID.test(paymentId)) {
    fail("Invalid payment attempt ID", 400);
  }

  const initialPayment = await Payment.findById(paymentId).lean();
  validatePayment(initialPayment);

  // Fetch authoritative Java state before opening a MongoDB transaction.
  const transaction = await javaPayment.getTransaction(
    initialPayment.javaTransactionId
  );

  const dbSession = await mongoose.startSession();

  try {
    let outcome;

    await dbSession.withTransaction(async () => {
      validateEnvironment();

      // Re-read inside the transaction to detect concurrent state changes.
      const payment = await Payment.findById(paymentId).session(dbSession);
      validatePayment(payment);

      const order = await Order.findById(payment.order).session(dbSession);
      validateSnapshot(payment, order, transaction);

      // A repeated SUCCESS must not modify timestamps or write again.
      if (payment.status === "SUCCESS") {
        if (
          order.paymentStatus !== "PAID" ||
          !payment.stripeSessionId ||
          !payment.stripePaymentIntentId ||
          !sameDate(payment.paidAt, order.paidAt)
        ) {
          fail("Successful payment requires reconciliation");
        }

        if (transaction.status !== "SUCCESS") {
          fail("Java and MongoDB finalized states differ");
        }

        if (!sameDate(payment.paidAt, transaction.paidAt)) {
          fail("Verified payment timestamp differs");
        }

        outcome = result("ALREADY_SYNCED", payment, order, transaction);
        return;
      }

      if (payment.status === "EXPIRED") {
        if (
          transaction.status !== "EXPIRED" ||
          order.paymentStatus !== "FAILED" ||
          !payment.stripeSessionId ||
          payment.paidAt != null ||
          order.paidAt != null ||
          payment.stripePaymentIntentId ||
          transaction.paidAt != null ||
          transaction.stripePaymentIntentId
        ) {
          fail("Expired payment requires reconciliation");
        }

        outcome = result("ALREADY_SYNCED", payment, order, transaction);
        return;
      }

      if (!ACTIVE.has(payment.status)) {
        fail("Finalized payment requires manual reconciliation");
      }

      // Do not overwrite cancellations, fulfilled orders, or paid orders.
      if (
        order.status !== "PLACED" ||
        order.paymentStatus !== "PENDING" ||
        payment.paidAt != null ||
        order.paidAt != null ||
        payment.refundedAt != null
      ) {
        fail("Order is no longer awaiting payment");
      }

      switch (transaction.status) {
        case "CREATED":
        case "INITIATED":
        case "PENDING":
          outcome = result("AWAITING_PAYMENT", payment, order, transaction);
          return;

        case "SUCCESS": {
          const paidAt = timestamp(transaction.paidAt);

          if (
            !TEST_SESSION.test(transaction.stripeSessionId || "") ||
            !INTENT_ID.test(transaction.stripePaymentIntentId || "") ||
            !Number.isFinite(paidAt)
          ) {
            fail("Verified successful payment details are incomplete");
          }

          payment.status = "SUCCESS";
          payment.stripeSessionId = transaction.stripeSessionId;
          payment.stripePaymentIntentId = transaction.stripePaymentIntentId;
          payment.paidAt = new Date(paidAt);
          payment.failureCode = "";
          payment.failureMessage = "";

          order.paymentStatus = "PAID";
          order.paidAt = new Date(paidAt);

          // Leave the restaurant fulfillment status unchanged.
          await payment.save({ session: dbSession });
          await order.save({ session: dbSession });

          outcome = result("PAYMENT_SUCCESS", payment, order, transaction);
          return;
        }

        case "EXPIRED":
          // Never expire based only on the local clock. Java must confirm
          // the actual Stripe session has expired without a recorded payment.
          if (
            !TEST_SESSION.test(transaction.stripeSessionId || "") ||
            transaction.paidAt != null ||
            transaction.stripePaymentIntentId ||
            payment.stripePaymentIntentId
          ) {
            fail("Expired Stripe session requires reconciliation");
          }

          payment.status = "EXPIRED";
          payment.stripeSessionId = transaction.stripeSessionId;
          payment.failureCode = "CHECKOUT_EXPIRED";
          payment.failureMessage = "Stripe Checkout session expired";

          order.paymentStatus = "FAILED";

          await payment.save({ session: dbSession });
          await order.save({ session: dbSession });

          outcome = result("PAYMENT_EXPIRED", payment, order, transaction);
          return;

        case "FAILED":
        case "CANCELLED":
        case "REFUNDED":
          // Keep the attempt protected until dedicated handlers exist.
          outcome = result("REQUIRES_RECONCILIATION", payment, order, transaction);
          return;

        default:
          fail("Unsupported Java payment status");
      }
    }, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
      readPreference: "primary",
    });

    return outcome;
  } finally {
    await dbSession.endSession();
  }
}

module.exports = { syncJavaPayment };
