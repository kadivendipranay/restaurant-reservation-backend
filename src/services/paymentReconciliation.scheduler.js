const mongoose = require("mongoose");
const { reconcilePendingPayments } = require("./paymentReconciliation.service");
const {
  isJavaReconciliationEnabled,
  reconcileJavaPendingPayments,
} = require("./javaPaymentReconciliation.service");

const INTERVAL_MS = 60000;
let timer = null;
let running = null;
let enabled = false;

function isNodeReconciliationEnabled() {
  return (
    process.env.PAYMENT_RECONCILIATION_ENABLED === "true" &&
    process.env.NODE_ENV !== "production" &&
    mongoose.connection.name === "restaurantdb_dev" &&
    !!process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")
  );
}

function startPaymentReconciliation() {
  if (enabled || running) return;

  const nodeEnabled = isNodeReconciliationEnabled();
  const javaEnabled = isJavaReconciliationEnabled();

  if (!nodeEnabled && !javaEnabled) {
    console.log("Payment reconciliation scheduler disabled");
    return;
  }

  enabled = true;
  console.log("Payment reconciliation scheduler started", {
    node: nodeEnabled,
    java: javaEnabled,
    intervalMs: INTERVAL_MS,
  });

  async function tick() {
    if (!enabled) return;

    running = (async () => {
      if (mongoose.connection.readyState !== 1) return;

      // Reconcile each engine independently. A failure in one worker
      // does not prevent recovery of the other engine's payments.
      if (enabled && isJavaReconciliationEnabled()) {
        try {
          const result = await reconcileJavaPendingPayments();
          console.log("Java payment reconciliation:", result);
        } catch (error) {
          console.error("Java reconciliation scheduler error:", error.name);
        }
      }

      if (enabled && isNodeReconciliationEnabled()) {
        try {
          const result = await reconcilePendingPayments();
          console.log("Node payment reconciliation:", {
            scanned: result.scanned,
            recovered: result.recovered,
            expired: result.expired,
            skipped: result.skipped,
            failed: result.failed,
          });
        } catch (error) {
          console.error("Node reconciliation scheduler error:", error.name);
        }
      }
    })();

    try {
      await running;
    } finally {
      running = null;
      if (enabled) timer = setTimeout(tick, INTERVAL_MS);
    }
  }

  timer = setTimeout(tick, INTERVAL_MS);
}

async function stopPaymentReconciliation() {
  enabled = false;
  clearTimeout(timer);
  timer = null;
  await running;
}

module.exports = {
  startPaymentReconciliation,
  stopPaymentReconciliation,
};
