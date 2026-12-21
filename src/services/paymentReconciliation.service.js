
// paymentReconciliation.service.js

const mongoose = require('mongoose');
const stripe = require('../config/stripe');
const Payment = require('../models/Payment');

const {
  reconcileTestPayment,
  reconcileExpiredTestPayment
} = require('../controllers/stripeWebhook.controller');

// ========================================
// CONFIGURATION
// ========================================

const ACTIVE_STATUSES = ['PENDING', 'PROCESSING'];
const BATCH_SIZE = 10;

let isRunning = false;
let cursor = null;

// ========================================
// ENVIRONMENT VALIDATION
// ========================================

function validateEnvironment() {
  if (
    process.env.NODE_ENV === 'production' ||
    mongoose.connection.name !== 'restaurantdb_dev' ||
    !process.env.STRIPE_SECRET_KEY?.trim().startsWith('sk_test_')
  ) {
    throw new Error(
      'Reconciliation is restricted to the development sandbox'
    );
  }
}

// ========================================
// FIND COMPLETED STRIPE EVENT
// ========================================

async function findCompletedEvent(session) {
  const events = stripe.events.list({
    type: 'checkout.session.completed',
    created: {
      gte: session.created
    },
    limit: 100
  });

  let inspected = 0;

  for await (const event of events) {
    inspected++;

    const snapshot = event.data?.object;

    if (
      event.livemode === false &&
      snapshot?.id === session.id &&
      snapshot.metadata?.application === 'ReserveDine' &&
      snapshot.metadata?.orderId === session.metadata.orderId &&
      snapshot.metadata?.paymentId === session.metadata.paymentId &&
      snapshot.payment_status === 'paid' &&
      snapshot.status === 'complete'
    ) {
      return event;
    }

    if (inspected >= 500) {
      break;
    }
  }

  return null;
}

// ========================================
// RECONCILE INDIVIDUAL NODE PAYMENT
// ========================================

async function reconcilePayment(payment) {
  validateEnvironment();

  // Java-managed payments are reconciled separately.
  // Legacy payments without paymentEngine belong to Node.

  if (
    payment.paymentEngine !== undefined &&
    payment.paymentEngine !== 'NODE'
  ) {
    return 'SKIPPED';
  }

  if (
    payment.provider !== 'STRIPE' ||
    payment.livemode !== false ||
    !ACTIVE_STATUSES.includes(payment.status)
  ) {
    return 'SKIPPED';
  }

  if (
    typeof payment.stripeSessionId !== 'string' ||
    !payment.stripeSessionId.startsWith('cs_test_')
  ) {
    return 'SESSION_MISSING';
  }

  const session = await stripe.checkout.sessions.retrieve(
    payment.stripeSessionId
  );

  // Verify Stripe session ownership and payment details.

  if (
    session.id !== payment.stripeSessionId ||
    session.livemode !== false ||
    session.mode !== 'payment' ||
    session.metadata?.application !== 'ReserveDine' ||
    session.metadata?.orderId !== String(payment.order) ||
    session.metadata?.paymentId !== String(payment._id) ||
    session.metadata?.userId !== String(payment.user) ||
    session.client_reference_id !== String(payment.order) ||
    session.amount_total !== payment.amount ||
    session.currency !== 'inr' ||
    payment.currency !== 'INR'
  ) {
    throw new Error('Stripe session verification failed');
  }

  // Recover expired payments.

  if (
    session.status === 'expired' &&
    session.payment_status === 'unpaid'
  ) {
    return reconcileExpiredTestPayment(session.id);
  }

  // Payment has not been completed yet.

  if (
    session.status !== 'complete' ||
    session.payment_status !== 'paid'
  ) {
    return 'AWAITING_PAYMENT';
  }

  // Recover successful payments.

  const event = await findCompletedEvent(session);

  if (!event) {
    return 'EVENT_NOT_FOUND';
  }

  return reconcileTestPayment(
    event.id,
    String(payment.order)
  );
}

// ========================================
// BATCH PAYMENT RECONCILIATION
// ========================================

async function reconcilePendingPayments() {
  validateEnvironment();

  if (isRunning) {
    return {
      skipped: true,
      reason: 'Reconciliation already running'
    };
  }

  isRunning = true;

  const summary = {
    scanned: 0,
    recovered: 0,
    expired: 0,
    skipped: 0,
    failed: 0,
    results: []
  };

  try {
    // Select only Node-managed and legacy payments.
    // Java-managed payments must not enter this process.

    const filter = {
      provider: 'STRIPE',
      livemode: false,

      status: {
        $in: ACTIVE_STATUSES
      },

      stripeSessionId: {
        $type: 'string',
        $regex: /^cs_test_/
      },

      $or: [
        {
          paymentEngine: 'NODE'
        },
        {
          paymentEngine: {
            $exists: false
          }
        }
      ]
    };

    // Rotate by immutable ID to avoid starving newer payments.

    const fetchBatch = (range, limit) =>
      Payment.find({
        ...filter,
        ...range
      })
        .sort({ _id: 1 })
        .limit(limit)
        .lean();

    let payments = await fetchBatch(
      cursor ? { _id: { $gt: cursor } } : {},
      BATCH_SIZE
    );

    if (cursor && payments.length < BATCH_SIZE) {
      payments = payments.concat(
        await fetchBatch(
          {
            _id: {
              $lte: cursor
            }
          },
          BATCH_SIZE - payments.length
        )
      );
    }

    if (!payments.length) {
      cursor = null;
    }

    // Process each eligible payment independently.

    for (const payment of payments) {
      cursor = payment._id;

      summary.scanned++;

      try {
        const result = await reconcilePayment(payment);

        if (result === 'PAYMENT_SUCCESS') {
          summary.recovered++;
        } else if (
          ['PAYMENT_EXPIRED', 'OLD_PAYMENT_EXPIRED'].includes(result)
        ) {
          summary.expired++;
        } else {
          summary.skipped++;
        }

        summary.results.push({
          paymentId: String(payment._id),
          orderId: String(payment.order),
          result
        });

      } catch (error) {
        summary.failed++;

        summary.results.push({
          paymentId: String(payment._id),
          orderId: String(payment.order),
          result: 'RECONCILIATION_FAILED'
        });

        console.error('Payment reconciliation failed:', {
          paymentId: String(payment._id),
          errorType: error.name
        });
      }
    }

    return summary;

  } finally {
    isRunning = false;
  }
}

// ========================================
// EXPORTS
// ========================================

module.exports = {
  reconcilePayment,
  reconcilePendingPayments
};
