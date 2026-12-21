//stripeWebhook.controller.js
const mongoose = require("mongoose");

const stripe = require("../config/stripe");
const Order = require("../models/Order");
const Payment = require("../models/Payment");

// ========================================
// CONSTANTS
// ========================================

const ACTIVE_PAYMENT_STATUSES = [
  "PENDING",
  "PROCESSING",
];

const SUPPORTED_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
];

// ========================================
// VALIDATION HELPERS
// ========================================

const isValidId = (id) =>
  typeof id === "string" &&
  /^[a-f0-9]{24}$/i.test(id);

const fail = (message) => {
  throw new Error(message);
};

function isReserveDineSession(checkoutSession) {
  const metadata = checkoutSession.metadata || {};

  return (
    metadata.application === "ReserveDine" ||
    (
      typeof metadata.orderNumber === "string" &&
      metadata.orderNumber.startsWith("RD-")
    )
  );
}

// Missing engine metadata is supported for legacy Node sessions.
function isNodePaymentSession(checkoutSession) {
  const engine = checkoutSession?.metadata?.paymentEngine;
  return engine === undefined || engine === "NODE";
}

// ========================================
// VALIDATE STRIPE SESSION
// ========================================

async function validateSession(
  checkoutSession,
  dbSession
) {
  const metadata = checkoutSession.metadata || {};

  if (!isNodePaymentSession(checkoutSession)) {
    fail("Stripe session is not owned by the Node payment engine");
  }

  const {
    orderId,
    paymentId,
    userId,
    orderNumber,
  } = metadata;

  if (
    !isValidId(orderId) ||
    !isValidId(paymentId) ||
    !isValidId(userId) ||
    typeof orderNumber !== "string"
  ) {
    fail("Invalid Stripe session metadata");
  }

  if (
    checkoutSession.livemode !== false ||
    checkoutSession.mode !== "payment"
  ) {
    fail("Invalid Stripe payment mode");
  }

  if (
    typeof checkoutSession.id !== "string" ||
    !checkoutSession.id.startsWith("cs_test_")
  ) {
    fail("Invalid Stripe Checkout Session ID");
  }

  const payment = await Payment.findOne({
    _id: paymentId,
    order: orderId,
    user: userId,
    provider: "STRIPE",
    livemode: false,
    $or: [
      { paymentEngine: "NODE" },
      { paymentEngine: { $exists: false } },
    ],
  }).session(dbSession);

  if (!payment) {
    fail("Payment record not found");
  }

  // Find the order independently of its current
  // payment attempt.

  const order = await Order.findOne({
    _id: orderId,
    user: userId,
    paymentMethod: "ONLINE",
    paymentProvider: "STRIPE",
  }).session(dbSession);

  if (!order) {
    fail("Matching online order not found");
  }

  if (
    payment.stripeSessionId &&
    payment.stripeSessionId !== checkoutSession.id
  ) {
    fail("Stripe session ID mismatch");
  }

  if (
    checkoutSession.client_reference_id !== orderId ||
    order.orderNumber !== orderNumber
  ) {
    fail("Order reference mismatch");
  }

  const expectedAmount = Math.round(
    order.totalAmount * 100
  );

  if (
    !Number.isSafeInteger(expectedAmount) ||
    expectedAmount <= 0 ||
    payment.amount !== expectedAmount ||
    checkoutSession.amount_total !== payment.amount
  ) {
    fail("Payment amount mismatch");
  }

  if (
    checkoutSession.currency !== "inr" ||
    payment.currency !== "INR" ||
    order.currency !== "INR"
  ) {
    fail("Payment currency mismatch");
  }

  const isCurrentPayment =
    String(order.payment) === String(payment._id);

  return {
    order,
    payment,
    isCurrentPayment,
  };
}

// ========================================
// PROCESS SUCCESSFUL PAYMENT
// ========================================

async function runTransactionWithResult(dbSession, callback) {
  let result;
  await dbSession.withTransaction(async () => {
    result = await callback();
    return result;
  });
  return result;
}

async function processSuccessfulPayment(
  checkoutSession,
  eventCreated
) {
  if (
    checkoutSession.payment_status !== "paid" ||
    checkoutSession.status !== "complete"
  ) {
    return "IGNORED_UNPAID_SESSION";
  }

  const paymentIntentId =
    typeof checkoutSession.payment_intent === "string"
      ? checkoutSession.payment_intent
      : checkoutSession.payment_intent?.id;

  if (
    typeof paymentIntentId !== "string" ||
    !paymentIntentId.startsWith("pi_")
  ) {
    fail("Invalid Stripe Payment Intent ID");
  }

  if (
    !Number.isSafeInteger(eventCreated) ||
    eventCreated <= 0
  ) {
    fail("Invalid Stripe event timestamp");
  }

  const dbSession = await mongoose.startSession();

  try {
    return await runTransactionWithResult(dbSession, async () => {
      const {
        order,
        payment,
        isCurrentPayment,
      } = await validateSession(
        checkoutSession,
        dbSession
      );

      if (
        payment.stripePaymentIntentId &&
        payment.stripePaymentIntentId !== paymentIntentId
      ) {
        fail("Stripe Payment Intent ID mismatch");
      }

      // Never silently ignore an unexpected
      // successful payment from an old attempt.

      if (!isCurrentPayment) {
        fail(
          "Successful payment from an old attempt requires reconciliation"
        );
      }

      // Duplicate successful event.

      if (
        payment.status === "SUCCESS" &&
        order.paymentStatus === "PAID"
      ) {
        return "ALREADY_PROCESSED";
      }

      // Never reverse a completed refund.

      if (
        payment.status === "REFUNDED" &&
        order.paymentStatus === "REFUNDED"
      ) {
        return "ALREADY_REFUNDED";
      }

      if (
        !ACTIVE_PAYMENT_STATUSES.includes(payment.status)
      ) {
        fail("Unexpected payment state");
      }

      if (
        order.status !== "PLACED" ||
        order.paymentStatus !== "PENDING"
      ) {
        fail("Unexpected order state");
      }

      const paidAt = new Date(eventCreated * 1000);

      // Update Payment collection.

      payment.status = "SUCCESS";
      payment.stripeSessionId = checkoutSession.id;
      payment.stripePaymentIntentId = paymentIntentId;
      payment.paidAt = paidAt;
      payment.failureCode = "";
      payment.failureMessage = "";

      await payment.save({
        session: dbSession,
      });

      // Update Order collection.

      order.paymentStatus = "PAID";
      order.paidAt = paidAt;

      await order.save({
        session: dbSession,
      });

      return "PAYMENT_SUCCESS";
    });
  } finally {
    await dbSession.endSession();
  }
}

// ========================================
// PROCESS EXPIRED CHECKOUT SESSION
// ========================================

async function processExpiredPayment(
  checkoutSession
) {
  if (
    checkoutSession.status !== "expired" ||
    checkoutSession.payment_status !== "unpaid"
  ) {
    return "IGNORED_NON_EXPIRED_SESSION";
  }

  const dbSession = await mongoose.startSession();

  try {
    return await runTransactionWithResult(dbSession, async () => {
      const {
        order,
        payment,
        isCurrentPayment,
      } = await validateSession(
        checkoutSession,
        dbSession
      );

      // Never overwrite successful or refunded
      // payment records.

      if (
        ["SUCCESS", "REFUNDED"].includes(payment.status)
      ) {
        return "IGNORED_TERMINAL_PAYMENT";
      }

      // Duplicate expiration event.

      if (payment.status === "EXPIRED") {
        if (
          isCurrentPayment &&
          order.paymentStatus === "PENDING"
        ) {
          fail("Inconsistent expired payment state");
        }

        return "ALREADY_EXPIRED";
      }

      if (
        !ACTIVE_PAYMENT_STATUSES.includes(payment.status)
      ) {
        fail("Unexpected expiration state");
      }

      // Expire the old payment attempt without
      // changing the current order payment status.

      if (!isCurrentPayment) {
        payment.status = "EXPIRED";
        payment.stripeSessionId = checkoutSession.id;

        payment.failureCode =
          "CHECKOUT_SESSION_EXPIRED";

        payment.failureMessage =
          "Previous Stripe Checkout session expired";

        await payment.save({
          session: dbSession,
        });

        return "OLD_PAYMENT_EXPIRED";
      }

      // Validate the current order state.

      if (
        order.status !== "PLACED" ||
        order.paymentStatus !== "PENDING"
      ) {
        fail("Unexpected order expiration state");
      }

      // Update Payment collection.

      payment.status = "EXPIRED";
      payment.stripeSessionId = checkoutSession.id;

      payment.failureCode =
        "CHECKOUT_SESSION_EXPIRED";

      payment.failureMessage =
        "Stripe Checkout session expired";

      await payment.save({
        session: dbSession,
      });

      // Update Order collection.

      order.paymentStatus = "FAILED";

      await order.save({
        session: dbSession,
      });

      return "PAYMENT_EXPIRED";
    });
  } finally {
    await dbSession.endSession();
  }
}

// ========================================
// STRIPE WEBHOOK ENDPOINT
// ========================================

async function handleStripeWebhook(req, res) {
  const webhookSecret =
    process.env.STRIPE_WEBHOOK_SECRET?.trim();

  if (!webhookSecret) {
    console.error(
      "Stripe webhook secret is not configured"
    );

    return res.status(503).json({
      success: false,
      message: "Webhook is not configured",
    });
  }

  const signature = req.headers["stripe-signature"];

  if (
    typeof signature !== "string" ||
    !Buffer.isBuffer(req.body)
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid webhook request",
    });
  }

  let event;

  // Verify Stripe's cryptographic signature.

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      webhookSecret
    );
  } catch (error) {
    console.error(
      "Stripe webhook signature verification failed"
    );

    return res.status(400).json({
      success: false,
      message: "Invalid webhook signature",
    });
  }

  // Accept test-mode events only.

  if (event.livemode !== false) {
    return res.status(400).json({
      success: false,
      message: "Live payment events are not supported",
    });
  }

  // Ignore unsupported event types.

  if (!SUPPORTED_EVENTS.includes(event.type)) {
    return res.status(200).json({
      received: true,
      ignored: true,
    });
  }

  try {
    const checkoutSession = event.data?.object;

    if (
      !checkoutSession ||
      checkoutSession.object !== "checkout.session"
    ) {
      fail("Invalid Checkout Session object");
    }

    // Ignore Stripe sessions belonging to
    // unrelated applications.

    if (!isReserveDineSession(checkoutSession)) {
      console.log(
        "Unrelated Stripe session ignored:",
        event.id
      );

      return res.status(200).json({
        received: true,
        ignored: true,
      });
    }

    if (!isNodePaymentSession(checkoutSession)) {
      console.log("Non-Node Stripe session ignored:", event.id);
      return res.status(200).json({
        received: true,
        ignored: true,
      });
    }

    let result;

    switch (event.type) {
      case "checkout.session.completed":
        result = await processSuccessfulPayment(
          checkoutSession,
          event.created
        );
        break;

      case "checkout.session.expired":
        result = await processExpiredPayment(
          checkoutSession
        );
        break;
    }

    console.log("Stripe webhook processed:", {
      eventId: event.id,
      eventType: event.type,
      result,
    });

    return res.status(200).json({
      received: true,
    });
  } catch (error) {
    console.error("Stripe webhook processing failed:", {
      eventId: event.id,
      eventType: event.type,
      message: error.message,
    });

    return res.status(500).json({
      success: false,
      message: "Webhook processing failed",
    });
  }
}

// ========================================
// EXPORT WEBHOOK CONTROLLER
// ========================================

// Backend-only recovery: never expose this as a public route.
async function reconcileTestPayment(eventId, orderId) {
  if (process.env.NODE_ENV === "production" ||
      mongoose.connection.name !== "restaurantdb_dev" ||
      !process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")) {
    fail("Reconciliation is restricted to the development sandbox");
  }
  if (!/^evt_[A-Za-z0-9]+$/.test(eventId) || !isValidId(orderId)) {
    fail("Invalid reconciliation references");
  }
  const event = await stripe.events.retrieve(eventId);
  const snapshot = event.data?.object;
  if (event.id !== eventId || event.livemode !== false ||
      event.type !== "checkout.session.completed" ||
      snapshot?.object !== "checkout.session" ||
      !isNodePaymentSession(snapshot) ||
      snapshot.metadata?.application !== "ReserveDine" ||
      snapshot.metadata.orderId !== orderId ||
      snapshot.status !== "complete" || snapshot.payment_status !== "paid") {
    fail("Event is not a matching successful sandbox payment");
  }
  const current = await stripe.checkout.sessions.retrieve(snapshot.id);
  if (current.id !== snapshot.id || current.livemode !== false ||
      current.status !== "complete" || current.payment_status !== "paid" ||
      current.metadata?.application !== "ReserveDine" ||
      !isNodePaymentSession(current) ||
      current.metadata.orderId !== orderId ||
      current.metadata.paymentId !== snapshot.metadata.paymentId ||
      current.payment_intent !== snapshot.payment_intent ||
      current.amount_total !== snapshot.amount_total ||
      current.currency !== snapshot.currency) {
    fail("Current Stripe session does not match the event");
  }
  const intent = await stripe.paymentIntents.retrieve(current.payment_intent);
  if (intent.livemode !== false || intent.status !== "succeeded" ||
      intent.amount_received !== current.amount_total ||
      intent.currency !== current.currency || typeof intent.latest_charge !== "string") {
    fail("Payment Intent verification failed");
  }
  const charge = await stripe.charges.retrieve(intent.latest_charge);
  if (charge.livemode !== false || !charge.paid || !charge.captured ||
      charge.payment_intent !== intent.id || charge.amount_refunded !== 0 ||
      charge.refunded || charge.disputed || charge.amount !== current.amount_total ||
      charge.currency !== current.currency) {
    fail("Charge requires manual review");
  }
  return processSuccessfulPayment(current, event.created);
}

async function reconcileExpiredTestPayment(sessionId) {
  // Restrict reconciliation to the development sandbox.
  if (
    process.env.NODE_ENV === "production" ||
    mongoose.connection.name !== "restaurantdb_dev" ||
    !process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")
  ) {
    fail("Reconciliation is restricted to the development sandbox");
  }

  if (
    typeof sessionId !== "string" ||
    !/^cs_test_[A-Za-z0-9]+$/.test(sessionId)
  ) {
    fail("Invalid Stripe Checkout Session ID");
  }

  // Retrieve the authoritative session from Stripe.
  const session = await stripe.checkout.sessions.retrieve(
    sessionId
  );

  if (
    session.id !== sessionId ||
    session.livemode !== false ||
    session.mode !== "payment" ||
    session.metadata?.application !== "ReserveDine" ||
    !isNodePaymentSession(session)
  ) {
    fail("Invalid Stripe sandbox session");
  }

  if (
    session.status !== "expired" ||
    session.payment_status !== "unpaid"
  ) {
    return "IGNORED_NON_EXPIRED_SESSION";
  }

  // Reuse the existing atomic expiration logic.
  return processExpiredPayment(session);
}


module.exports = {
  handleStripeWebhook,
  reconcileTestPayment,
  reconcileExpiredTestPayment,
};