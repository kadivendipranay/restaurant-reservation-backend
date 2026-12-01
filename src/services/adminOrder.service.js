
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

  // Base filters exclude the selected order status.
  // This allows every status tab to display its
  // matching count independently.
  const baseFilter = {};

  const allowedFilters = [
    ["orderType", types],
    ["paymentStatus", paymentStatuses],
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

  // Customer name, phone and order reference search.
  if (query.search !== undefined) {
    if (
      typeof query.search !== "string" ||
      query.search.length > 100
    ) {
      fail("Invalid search");
    }

    const search = query.search.trim();

    if (search) {
      // Escape regex special characters.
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

  // Apply the selected status only to the order list.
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

  // Fetch paginated orders and matching status counts.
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

  // Include every status, even when its count is zero.
  const statusCounts = createStatusCounts();

  let totalMatchingOrders = 0;

  for (const row of countRows) {
    totalMatchingOrders += row.count;

    if (statuses.includes(row._id)) {
      statusCounts[row._id] = row.count;
    }
  }

  // Pagination must reflect the selected status.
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
    },
    {
      $set: changes,
    },
    {
      new: true,
      runValidators: true,
    }
  );

  if (!updated) {
    fail(
      "Order changed. Refresh and try again.",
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

  if (
    status === "COMPLETED" &&
    order.paymentStatus !== "PAID"
  ) {
    fail(
      "Record payment before completing the order",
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
    reason.length > 500
  ) {
    fail(
      "Enter a cancellation reason (1–500 characters)"
    );
  }

  const order = await currentOrder(id);

  const cancellableStatuses = [
    "PLACED",
    "CONFIRMED",
    "PREPARING",
    "READY",
  ];

  if (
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

  const eligibleStatus =
    order.orderType === "DELIVERY"
      ? "OUT_FOR_DELIVERY"
      : "READY";

  if (
    order.status !== eligibleStatus ||
    order.paymentMethod !== "CASH" ||
    order.paymentStatus !== "PENDING"
  ) {
    fail(
      "Cash payment cannot be recorded for this order",
      409
    );
  }

  return atomicUpdate(order, {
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
      },
    },
  ]);

  const statusCounts = createStatusCounts();

  let totalOrders = 0;
  let collectedAmount = 0;
  let pendingAmount = 0;
  let totalOrderValue = 0;

  for (const row of rows) {
    statusCounts[row._id] = row.count;

    totalOrders += row.count;
    collectedAmount += row.collected;
    pendingAmount += row.pending;

    if (row._id !== "CANCELLED") {
      totalOrderValue += row.orderValue;
    }
  }

  return {
    totalOrders,
    statusCounts,
    collectedAmount: round(collectedAmount),
    pendingAmount: round(pendingAmount),
    totalOrderValue: round(totalOrderValue),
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
