// Save in scripts/test-java-payment-sync.js.
// One-off development-only integration test. Not a public route.
require("dotenv").config();
const mongoose = require("mongoose");
const Order = require("../src/models/Order");
const Payment = require("../src/models/Payment");
const java = require("../src/services/javaPayment.client");
const { syncJavaPayment } = require("../src/services/javaPaymentSync.service");
const { isJavaSandbox } =
  require("../src/services/javaPaymentEnvironment");

const [action, orderId] = process.argv.slice(2);
const TEST_MARKER = "Java integration sandbox test";
const TEST_NAME = "ReserveDine Java Test";
const TEST_SESSION = /^cs_test_[A-Za-z0-9]+$/;
const TXN = /^TXN-[0-9a-f-]{36}$/i;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function stamp(value) {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function validateOrder(order, pendingOnly) {
  check(order && order.customerName === TEST_NAME &&
    order.specialInstructions === TEST_MARKER, "Not the designated sandbox order");
  check(order.paymentMethod === "ONLINE" && order.paymentProvider === "STRIPE" &&
    order.currency === "INR", "Order payment configuration mismatch");
  if (pendingOnly) {
    check(order.status === "PLACED" && order.paymentStatus === "PENDING" &&
      order.paidAt == null, "Order is no longer awaiting payment; use sync mode");
  }
}

function validatePayment(order, payment) {
  check(payment && payment.paymentEngine === "JAVA" &&
    payment.provider === "STRIPE" && payment.livemode === false &&
    String(order.payment) === String(payment._id) &&
    String(order._id) === String(payment.order) &&
    String(order.user) === String(payment.user) &&
    Number.isSafeInteger(payment.amount) && payment.amount > 0 &&
    payment.amount === Math.round(order.totalAmount * 100) &&
    payment.currency === order.currency &&
    Number.isFinite(stamp(payment.expiresAt)) &&
    stamp(payment.expiresAt) === stamp(order.paymentExpiresAt),
    "Linked payment does not match test order");
}

async function prepare() {
  let result;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(orderId).session(session);
      validateOrder(order, true);

      let payment;

      if (order.payment) {
        payment = await Payment.findById(order.payment).session(session);
      } else {
        check(!(await Payment.exists({ order: order._id }).session(session)),
          "Order has payment history; refusing to create another attempt");

        const amount = Math.round(order.totalAmount * 100);
        check(Number.isSafeInteger(amount) && amount >= 100, "Invalid payment amount");
        const expiresAt = new Date((Math.floor(Date.now() / 1000) + 3600) * 1000);

        [payment] = await Payment.create([{
          order: order._id,
          user: order.user,
          provider: "STRIPE",
          paymentEngine: "JAVA",
          amount,
          currency: "INR",
          status: "PENDING",
          expiresAt,
          livemode: false,
        }], { session });

        order.payment = payment._id;
        order.paymentExpiresAt = expiresAt;
        await order.save({ session });
      }

      validatePayment(order, payment);
      check(payment.status === "PENDING" ||
        payment.status === "PROCESSING", "Use sync mode to inspect finalized payment");
      result = { order: order.toObject(), payment: payment.toObject() };
    });
    return result;
  } finally {
    await session.endSession();
  }
}

function validateJava(payment, order, transaction) {
  check(transaction && TXN.test(transaction.transactionId) &&
    (!payment.javaTransactionId ||
      transaction.transactionId === payment.javaTransactionId) &&
    transaction.paymentAttemptId === String(payment._id) &&
    transaction.idempotencyKey === payment.idempotencyKey &&
    transaction.orderId === String(order._id) &&
    transaction.userId === String(order.user) &&
    transaction.amount === payment.amount / 100 &&
    transaction.currency === payment.currency &&
    stamp(transaction.expiresAt) === stamp(payment.expiresAt),
    "Java transaction does not match MongoDB payment");
}

async function attach(payment, field, value) {
  const query = {
    _id: payment._id,
    order: payment.order,
    user: payment.user,
    paymentEngine: "JAVA",
    status: "PENDING",
    $or: [{ [field]: null }, { [field]: value }],
  };
  if (field === "stripeSessionId") query.javaTransactionId = payment.javaTransactionId;
  const updated = await Payment.findOneAndUpdate(
    query, { $set: { [field]: value } }, { new: true, runValidators: true }
  );
  check(updated, "Payment changed concurrently; inspect before retrying");
  return updated.toObject();
}

async function checkout() {
  let { order, payment } = await prepare();
  const expiration = payment.expiresAt.toISOString();

  let transaction = payment.javaTransactionId
    ? await java.getTransaction(payment.javaTransactionId)
    : await java.createTransaction({
        paymentAttemptId: String(payment._id),
        idempotencyKey: payment.idempotencyKey,
        orderId: String(order._id),
        userId: String(order.user),
        amount: payment.amount / 100,
        currency: payment.currency,
        expiresAt: expiration,
      });

  validateJava(payment, order, transaction);
  if (!payment.javaTransactionId) {
    payment = await attach(payment, "javaTransactionId", transaction.transactionId);
  }
  console.log("Java transaction linked:", transaction.transactionId);

  check(["CREATED", "INITIATED"].includes(transaction.status),
    "Java payment no longer open; run sync instead");

  let sessionId = payment.stripeSessionId || transaction.stripeSessionId;
  if (!sessionId) {
    check(payment.status === "PENDING", "Payment requires reconciliation");
    check(stamp(expiration) - Date.now() > 31 * 60 * 1000,
      "Not enough time remains to create checkout; do not replace this attempt");

    const response = await java.initiateCheckout(transaction.transactionId, expiration);
    check(response.transactionId === transaction.transactionId &&
      stamp(response.expiresAt) === stamp(expiration) &&
      response.status === "INITIATED", "Unexpected Java checkout response");
    sessionId = response.stripeSessionId;
  }

  // Verify the actual Checkout Session using the configured test Stripe account,
  // before printing a URL or asking the developer to pay.
  check(TEST_SESSION.test(sessionId || ""), "Expected a Stripe test session");
  const stripe = require("../src/config/stripe");
  const stripeSession = await stripe.checkout.sessions.retrieve(sessionId);
  const metadata = stripeSession.metadata || {};
  check(stripeSession.livemode === false &&
    stripeSession.id === sessionId &&
    stripeSession.mode === "payment" &&
    stripeSession.amount_total === payment.amount &&
    stripeSession.currency === "inr" &&
    stripeSession.expires_at * 1000 === stamp(expiration) &&
    stripeSession.client_reference_id === transaction.transactionId &&
    metadata.application === "ReserveDine" &&
    metadata.paymentEngine === "JAVA" &&
    metadata.transactionId === transaction.transactionId &&
    metadata.orderId === String(order._id) &&
    metadata.paymentId === String(payment._id) &&
    metadata.userId === String(order.user),
    "Stripe session does not match the Java sandbox attempt");

  if (stripeSession.status !== "open" || stripeSession.payment_status !== "unpaid") {
    console.log("Stripe status:", stripeSession.status, stripeSession.payment_status);
    throw new Error("Do not pay again. Run sync and inspect the Java webhook.");
  }

  check(typeof stripeSession.url === "string", "Checkout URL unavailable");
  const url = new URL(stripeSession.url);
  check(url.protocol === "https:" && url.hostname === "checkout.stripe.com" &&
    !url.username && !url.password && !url.port, "Unexpected checkout URL");

  if (!payment.stripeSessionId) {
    payment = await attach(payment, "stripeSessionId", sessionId);
  } else {
    check(payment.stripeSessionId === sessionId, "Stored Stripe session differs");
  }
  const latestOrder = await Order.findById(order._id).lean();
  validateOrder(latestOrder, true);
  validatePayment(latestOrder, payment);

  console.log("Payment attempt:", String(payment._id));
  console.log("Amount:", payment.amount / 100, payment.currency);
  console.log("Engine: JAVA");
  console.log("Stripe test session:", sessionId);
  console.log("Checkout URL (sandbox; do not share):", stripeSession.url);
  console.log("After verified payment, run the same script with sync instead of checkout.");
}

async function sync() {
  const order = await Order.findById(orderId).lean();
  validateOrder(order, false);
  check(order.payment, "No payment is linked");
  const payment = await Payment.findById(order.payment).lean();
  validatePayment(order, payment);

  const result = await syncJavaPayment(String(payment._id));
  console.log("Synchronization:", result);
  if (result.result === "PAYMENT_SUCCESS" ||
      (result.result === "ALREADY_SYNCED" && result.paymentStatus === "SUCCESS")) {
    const before = await Payment.findById(payment._id).lean();
    const orderBefore = await Order.findById(orderId).lean();
    const replay = await syncJavaPayment(String(payment._id));
    const after = await Payment.findById(payment._id).lean();
    const orderAfter = await Order.findById(orderId).lean();

    check(before.status === "SUCCESS" && orderBefore.paymentStatus === "PAID" &&
      after.status === "SUCCESS" && orderAfter.paymentStatus === "PAID" &&
      replay.result === "ALREADY_SYNCED" &&
      stamp(before.paidAt) === stamp(after.paidAt) &&
      stamp(before.updatedAt) === stamp(after.updatedAt) &&
      stamp(orderBefore.paidAt) === stamp(orderAfter.paidAt) &&
      stamp(orderBefore.updatedAt) === stamp(orderAfter.updatedAt), "Replay check failed");

    console.log("PASS: Java SUCCESS -> MongoDB Payment SUCCESS -> Order PAID");
    console.log("PASS: duplicate synchronization made no changes");
    console.log("MongoDB evidence:", {
      paymentStatus: after.status,
      orderPaymentStatus: orderAfter.paymentStatus,
      paidAt: after.paidAt,
    });
  } else {
    console.log("Not a successful paid-order test yet. Do not pay again.");
    process.exitCode = 1;
  }
}

async function main() {
  check(["checkout", "sync"].includes(action) &&
    /^[a-f0-9]{24}$/i.test(orderId || ""),
    "Usage: node scripts/test-java-payment-sync.js checkout|sync ORDER_ID");
  check(process.env.NODE_ENV !== "production" &&
    process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_"),
    "Only the development Stripe test environment is allowed");
  const javaUrl = new URL(process.env.JAVA_PAYMENT_SERVICE_URL || "");
  check(["localhost", "127.0.0.1", "[::1]"].includes(javaUrl.hostname) &&
    javaUrl.port === "8081", "Java payment service must be local on port 8081");
  check(process.env.MONGO_URI, "MONGO_URI missing");

  try {
    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000,
    });
    check(mongoose.connection.name === "restaurantdb_dev",
      "Refusing to write outside restaurantdb_dev");
    if (action === "checkout") await checkout();
    else await sync();
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error("Test stopped:", error.name, error.code || "", error.message);
  process.exitCode = 1;
});
