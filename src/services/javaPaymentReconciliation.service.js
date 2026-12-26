const Payment = require("../models/Payment");
const { syncJavaPayment } = require("./javaPaymentSync.service");
const { isJavaSandbox } = require("./javaPaymentEnvironment");

// ========================================
// CONFIGURATION
// ========================================

const BATCH_SIZE = 3;

let cursor = null;
let running = false;

// ========================================
// SANDBOX VALIDATION
// ========================================

function isJavaReconciliationEnabled() {
  return (
    process.env.JAVA_PAYMENT_RECONCILIATION_ENABLED === "true" &&
    isJavaSandbox()
  );
}

// ========================================
// JAVA PAYMENT RECONCILIATION
// ========================================

async function reconcileJavaPendingPayments() {
  const summary = {
    scanned: 0,
    recovered: 0,
    expired: 0,
    skipped: 0,
    failed: 0,
  };

  // Prevent overlapping execution within this process.
  if (running || !isJavaReconciliationEnabled()) {
    return summary;
  }

  running = true;

  try {
    const filter = {
      paymentEngine: "JAVA",
      provider: "STRIPE",
      livemode: false,
      status: {
        $in: ["PENDING", "PROCESSING"],
      },
      javaTransactionId: {
        $type: "string",
        $regex: /^TXN-/,
      },
    };

    if (cursor) {
      filter._id = { $gt: cursor };
    }

    const payments = await Payment.find(filter)
      .sort({ _id: 1 })
      .limit(BATCH_SIZE)
      .select("_id")
      .lean();

    for (const payment of payments) {
      // Revalidate the sandbox before each synchronization.
      if (!isJavaReconciliationEnabled()) {
        return summary;
      }

      cursor = payment._id;
      summary.scanned++;

      try {
        const result = await syncJavaPayment(
          String(payment._id)
        );

        switch (result.result) {
          case "PAYMENT_SUCCESS":
            summary.recovered++;
            break;

          case "PAYMENT_EXPIRED":
            summary.expired++;
            break;

          default:
            summary.skipped++;
        }
      } catch (error) {
        summary.failed++;

        console.warn(
          "Java payment synchronization retry needed:",
          {
            errorType: error?.name || "Error",
          }
        );
      }
    }

    // Restart scanning after reaching the end.
    if (payments.length < BATCH_SIZE) {
      cursor = null;
    }

    return summary;

  } finally {
    running = false;
  }
}

// ========================================
// EXPORTS
// ========================================

module.exports = {
  isJavaReconciliationEnabled,
  reconcileJavaPendingPayments,
};