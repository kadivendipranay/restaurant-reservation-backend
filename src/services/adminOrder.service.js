
const Order = require("../models/Order");

// ========================================
// ORDER CONSTANTS
// ========================================

const statuses = [
  "PLACED",
  "CONFIRMED",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
  "CANCELLED",
];

const types = [
  "DINE_IN",
  "TAKEAWAY",
  "DELIVERY",
];

const paymentStatuses = [
  "PENDING",
  "PAID",
  "FAILED",
  "REFUNDED",
];

const paymentMethods = [
  "CASH",
  "ONLINE",
];

// ========================================
// VALIDATION HELPERS
// ========================================

const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), {
    statusCode,
  });
};

const checkId = (id) => {
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{24}$/i.test(id)
  ) {
    fail("Invalid order ID");
  }
};

const integer = (value, fallback, max) => {
  if (value === undefined) return fallback;

  if (
    typeof value !== "string" ||
    !/^\d+$/.test(value) ||
    Number(value) < 1 ||
    Number(value) > max
  ) {
    fail("Invalid pagination");
  }

  return Number(value);
};

const createStatusCounts = () =>
  Object.fromEntries(
    statuses.map((status) => [status, 0])
  );

const round = (value) =>
  Math.round(value * 100) / 100;

// ========================================
// LIST ORDERS WITH DYNAMIC FILTER COUNTS
// ========================================

async function listOrders(query = {}) {
  const page = integer(query.page, 1, 10000);
  const limit = integer(query.limit, 10, 50);

  // Exclude selected order status from base filters
  // so each status tab displays its matching count.

  const baseFilter = {};

  const allowedFilters = [
    ["orderType", types],
    ["paymentStatus", paymentStatuses],
    ["paymentMethod", paymentMethods],
  ];

  for (const [key, allowed] of allowedFilters) {
    if (
      query[key] !== undefined &&
      query[key] !== "ALL"
    ) {
      if (!allowed.includes(query[key])) {
        fail(`Invalid ${key}`);
      }

      baseFilter[key] = query[key];
    }
  }

  // Search by customer name, phone or order number.

  if (query.search !== undefined) {
    if (
      typeof query.search !== "string" ||
      query.search.length > 100
    ) {
      fail("Invalid search");
    }

    const search = query.search.trim();

    if (search) {
      const pattern = search.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

      baseFilter.$or = [
        "orderNumber",
        "customerName",
        "phone",
      ].map((key) => ({
        [key]: {
          $regex: pattern,
          $options: "i",
        },
      }));
    }
  }

  // Apply selected status only to order results.

  const filter = { ...baseFilter };

  if (
    query.status !== undefined &&
    query.status !== "ALL"
  ) {
    if (!statuses.includes(query.status)) {
      fail("Invalid status");
    }

    filter.status = query.status;
  }

  const [data, countRows] = await Promise.all([
    Order.find(filter)
      .sort({
        createdAt: -1,
        _id: -1,
      })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),

    Order.aggregate([
      {
        $match: baseFilter,
      },
      {
        $group: {
          _id: "$status",
          count: {
            $sum: 1,
          },
        },
      },
    ]),
  ]);

  const statusCounts = createStatusCounts();

  let totalMatchingOrders = 0;

  for (const row of countRows) {
    totalMatchingOrders += row.count;

    if (statuses.includes(row._id)) {
      statusCounts[row._id] = row.count;
    }
  }

  const total = filter.status
    ? statusCounts[filter.status]
    : totalMatchingOrders;

  return {
    data,

    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },

    filterCounts: {
      ALL: totalMatchingOrders,
      ...statusCounts,
    },
  };
}

// ========================================
// GET CURRENT ORDER
// ========================================

async function currentOrder(id) {
  checkId(id);

  const order = await Order.findById(id).lean();

  if (!order) {
    fail("Order not found", 404);
  }

  return order;
}

// ========================================
// ATOMIC ORDER UPDATE
// ========================================

async function atomicUpdate(order, changes) {
  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,

      // Ensure the payment reference has not changed.
      payment: order.payment ?? null,
    },
    {
      $set: changes,
    },
    {
      returnDocument: "after",
      runValidators: true,
    }
  );

  if (!updated) {
    fail(
      "Order or payment changed. Refresh and try again.",
      409
    );
  }

  return updated;
}

// ========================================
// UPDATE ORDER STATUS
// ========================================

async function updateStatus(id, status) {
  const order = await currentOrder(id);

  const next = {
    PLACED: "CONFIRMED",
    CONFIRMED: "PREPARING",
    PREPARING: "READY",

    READY:
      order.orderType === "DELIVERY"
        ? "OUT_FOR_DELIVERY"
        : "COMPLETED",

    OUT_FOR_DELIVERY:
      order.orderType === "DELIVERY"
        ? "COMPLETED"
        : null,
  };

  if (
    !statuses.includes(status) ||
    next[order.status] !== status
  ) {
    fail("Invalid order status transition", 409);
  }

  // ======================================
  // ONLINE PAYMENT SECURITY
  // ======================================

  // Online orders must be paid before
  // restaurant processing can begin or continue.

  if (order.paymentMethod === "ONLINE") {
    if (order.paymentStatus !== "PAID") {
      fail(
        "Online payment must be verified before processing this order",
        409
      );
    }

    if (
      order.paymentProvider !== "STRIPE" ||
      !order.payment ||
      !order.paidAt
    ) {
      fail(
        "Verified online payment details are missing",
        409
      );
    }
  }

  // ======================================
  // COMPLETION PAYMENT VALIDATION
  // ======================================

  if (
    status === "COMPLETED" &&
    order.paymentStatus !== "PAID"
  ) {
    fail(
      "Payment must be completed before closing the order",
      409
    );
  }

  return atomicUpdate(order, {
    status,

    ...(status === "COMPLETED"
      ? {
          completedAt: new Date(),
        }
      : {}),
  });
}

// ========================================
// CANCEL ORDER
// ========================================

async function cancelOrder(id, reason) {
  if (
    typeof reason !== "string" ||
    !reason.trim() ||
    reason.trim().length > 500
  ) {
    fail(
      "Enter a cancellation reason (1–500 characters)"
    );
  }

  const order = await currentOrder(id);

  // Online payment cancellation must be handled
  // through a dedicated payment-aware workflow.

  if (order.paymentMethod === "ONLINE") {
    fail(
      "Online orders require payment-aware cancellation or refund processing",
      409
    );
  }

  const cancellableStatuses = [
    "PLACED",
    "CONFIRMED",
    "PREPARING",
    "READY",
  ];

  if (
    order.paymentMethod !== "CASH" ||
    !cancellableStatuses.includes(order.status) ||
    order.paymentStatus !== "PENDING"
  ) {
    fail("Order cannot be cancelled", 409);
  }

  return atomicUpdate(order, {
    status: "CANCELLED",
    cancellationReason: reason.trim(),
    cancelledAt: new Date(),
  });
}

// ========================================
// RECORD CASH PAYMENT
// ========================================

async function collectPayment(id) {
  const order = await currentOrder(id);

  // Prevent manual payment updates for Stripe orders.

  if (order.paymentMethod !== "CASH") {
    fail(
      "Online payments must be verified through the payment provider",
      409
    );
  }

  const eligibleStatus =
    order.orderType === "DELIVERY"
      ? "OUT_FOR_DELIVERY"
      : "READY";

  if (
    order.status !== eligibleStatus ||
    order.paymentStatus !== "PENDING"
  ) {
    fail(
      "Cash payment cannot be recorded for this order",
      409
    );
  }

  return atomicUpdate(order, {
    paymentProvider: "CASH",
    paymentStatus: "PAID",
    paidAt: new Date(),
  });
}

// ========================================
// GLOBAL DASHBOARD STATISTICS
// ========================================

async function getStats() {
  const rows = await Order.aggregate([
    {
      $group: {
        _id: "$status",

        count: {
          $sum: 1,
        },

        orderValue: {
          $sum: "$totalAmount",
        },

        // Total recorded payments
        collected: {
          $sum: {
            $cond: [
              {
                $eq: ["$paymentStatus", "PAID"],
              },
              "$totalAmount",
              0,
            ],
          },
        },

        // Outstanding payments
        pending: {
          $sum: {
            $cond: [
              {
                $and: [
                  {
                    $eq: [
                      "$paymentStatus",
                      "PENDING",
                    ],
                  },
                  {
                    $ne: [
                      "$status",
                      "CANCELLED",
                    ],
                  },
                ],
              },
              "$totalAmount",
              0,
            ],
          },
        },

        // Cash payment collection
        cashCollected: {
          $sum: {
            $cond: [
              {
                $and: [
                  {
                    $eq: ["$paymentMethod", "CASH"],
                  },
                  {
                    $eq: ["$paymentStatus", "PAID"],
                  },
                ],
              },
              "$totalAmount",
              0,
            ],
          },
        },

        // Online payment collection
        onlineCollected: {
          $sum: {
            $cond: [
              {
                $and: [
                  {
                    $eq: ["$paymentMethod", "ONLINE"],
                  },
                  {
                    $eq: ["$paymentStatus", "PAID"],
                  },
                ],
              },
              "$totalAmount",
              0,
            ],
          },
        },

        // Fully refunded order amount
        refunded: {
          $sum: {
            $cond: [
              {
                $eq: ["$paymentStatus", "REFUNDED"],
              },
              "$totalAmount",
              0,
            ],
          },
        },

        // Failed online payment amount
        failedOnline: {
          $sum: {
            $cond: [
              {
                $and: [
                  {
                    $eq: ["$paymentMethod", "ONLINE"],
                  },
                  {
                    $eq: ["$paymentStatus", "FAILED"],
                  },
                  {
                    $ne: ["$status", "CANCELLED"],
                  },
                ],
              },
              "$totalAmount",
              0,
            ],
          },
        },
      },
    },
  ]);

  const statusCounts = createStatusCounts();

  let totalOrders = 0;
  let collectedAmount = 0;
  let pendingAmount = 0;
  let totalOrderValue = 0;

  let cashCollectedAmount = 0;
  let onlineCollectedAmount = 0;
  let refundedAmount = 0;
  let failedOnlineAmount = 0;

  for (const row of rows) {
    if (statuses.includes(row._id)) {
      statusCounts[row._id] = row.count;
    }

    totalOrders += row.count;
    collectedAmount += row.collected;
    pendingAmount += row.pending;

    cashCollectedAmount += row.cashCollected;
    onlineCollectedAmount += row.onlineCollected;
    refundedAmount += row.refunded;
    failedOnlineAmount += row.failedOnline;

    if (row._id !== "CANCELLED") {
      totalOrderValue += row.orderValue;
    }
  }

  return {
    // Existing analytics fields
    totalOrders,
    statusCounts,
    collectedAmount: round(collectedAmount),
    pendingAmount: round(pendingAmount),
    totalOrderValue: round(totalOrderValue),

    // New payment analytics fields
    cashCollectedAmount: round(cashCollectedAmount),
    onlineCollectedAmount: round(onlineCollectedAmount),
    refundedAmount: round(refundedAmount),
    failedOnlineAmount: round(failedOnlineAmount),

    currency: "INR",
  };
}

// ========================================
// EXPORT SERVICES
// ========================================

module.exports = {
  listOrders,
  updateStatus,
  cancelOrder,
  collectPayment,
  getStats,
};
