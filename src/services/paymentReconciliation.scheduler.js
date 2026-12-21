//paymentReconciliation.scheduler.js
const mongoose = require('mongoose');
const { reconcilePendingPayments } = require('./paymentReconciliation.service');
const INTERVAL_MS = 60000;
let timer = null;
let running = null;
let enabled = false;
function startPaymentReconciliation() {
  if (enabled || running) return;
  if (process.env.PAYMENT_RECONCILIATION_ENABLED !== 'true' || process.env.NODE_ENV === 'production' || mongoose.connection.name !== 'restaurantdb_dev' || !process.env.STRIPE_SECRET_KEY?.trim().startsWith('sk_test_')) {
    console.log('Payment reconciliation scheduler disabled');
    return;
  }
  enabled = true;
  console.log('Payment reconciliation scheduler started (60s after each run)');
  async function tick() {
    if (!enabled) return;
    running = (async () => {
      try {
        if (mongoose.connection.readyState !== 1) return;
        const result = await reconcilePendingPayments();
        console.log('Payment reconciliation:', {scanned:result.scanned,recovered:result.recovered,expired:result.expired,skipped:result.skipped,failed:result.failed});
      } catch (error) { console.error('Reconciliation scheduler error:', error.name); }
    })();
    try { await running; } finally {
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
module.exports = {startPaymentReconciliation,stopPaymentReconciliation};
