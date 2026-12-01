
const service = require("../services/adminOrder.service");

// Common response and error handler
const wrap = (handler) => async (req, res) => {
  try {
    const result = await handler(req);

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    const status =
      error.statusCode ||
      (error.name === "ValidationError" ? 400 : 500);

    if (status === 500) {
      console.error("Admin order error:", error);
    }

    return res.status(status).json({
      success: false,
      message:
        status === 500
          ? "Unable to process order request"
          : error.message,
    });
  }
};

// Get all customer orders
const listOrders = wrap(async (req) => {
  return service.listOrders(req.query);
});

// Get order analytics
const getStats = wrap(async () => {
  return {
    data: await service.getStats(),
  };
});

// Update order status
const updateStatus = wrap(async (req) => {
  const data = await service.updateStatus(
    req.params.id,
    req.body?.status
  );

  return {
    message: "Order status updated successfully",
    data,
  };
});

// Cancel customer order
const cancelOrder = wrap(async (req) => {
  const data = await service.cancelOrder(
    req.params.id,
    req.body?.reason
  );

  return {
    message: "Order cancelled successfully",
    data,
  };
});

// Record cash payment
const collectPayment = wrap(async (req) => {
  const data = await service.collectPayment(
    req.params.id
  );

  return {
    message: "Cash payment recorded successfully",
    data,
  };
});

module.exports = {
  listOrders,
  getStats,
  updateStatus,
  cancelOrder,
  collectPayment,
};
