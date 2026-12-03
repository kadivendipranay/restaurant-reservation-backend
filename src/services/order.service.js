//order.service.js
const Order = require("../models/Order");
const { getMenuItemById } = require("../data/menuData");

const MAX_QUANTITY = 99;
const MAX_ORDER_ITEMS = 100;
const TAX_RATE = 0.05;
const DELIVERY_CHARGE = 40;

const ORDER_TYPES = [
  "DINE_IN",
  "TAKEAWAY",
  "DELIVERY",
];

const PAYMENT_METHODS = [
  "CASH",
  "ONLINE",
];

const createError = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const roundAmount = (amount) =>
  Math.round(amount * 100) / 100;

// Validate items and calculate trusted prices
const calculateOrder = (items, orderType) => {
  if (!ORDER_TYPES.includes(orderType)) {
    throw createError("Invalid order type");
  }

  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > MAX_ORDER_ITEMS
  ) {
    throw createError("Invalid order items");
  }

  const quantities = new Map();

  for (const item of items) {
    if (!item || typeof item !== "object") {
      throw createError("Invalid food item");
    }

    const { foodId, quantity } = item;

    if (!Number.isSafeInteger(foodId) || foodId < 1) {
      throw createError("Invalid food ID");
    }

    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QUANTITY
    ) {
      throw createError("Invalid item quantity");
    }

    const totalQuantity =
      (quantities.get(foodId) || 0) + quantity;

    if (totalQuantity > MAX_QUANTITY) {
      throw createError(
        "Maximum quantity exceeded for food ID " + foodId
      );
    }

    quantities.set(foodId, totalQuantity);
  }

  const validatedItems = [];
  let subtotal = 0;

  for (const [foodId, quantity] of quantities) {
    const food = getMenuItemById(foodId);

    if (!food) {
      throw createError(
        `Food item ${foodId} not found`,
        404
      );
    }

    if (food.available !== true) {
      throw createError(
        `${food.name} is currently unavailable`
      );
    }

    const itemTotal = roundAmount(
      food.price * quantity
    );

    subtotal += itemTotal;

    validatedItems.push({
      foodId: food.id,
      name: food.name,
      image: food.image,
      price: food.price,
      quantity,
      itemTotal,
    });
  }

  subtotal = roundAmount(subtotal);

  const tax = roundAmount(subtotal * TAX_RATE);

  const deliveryCharge =
    orderType === "DELIVERY"
      ? DELIVERY_CHARGE
      : 0;

  const totalAmount = roundAmount(
    subtotal + tax + deliveryCharge
  );

  return {
    items: validatedItems,
    subtotal,
    tax,
    deliveryCharge,
    totalAmount,
  };
};

// Create and save a new order
const createOrder = async (userId, orderData) => {
  if (!userId) {
    throw createError("Authentication required", 401);
  }

  const {
    items,
    orderType,
    customerName,
    phone,
    deliveryAddress,
    pincode,
    specialInstructions,
    paymentMethod = "CASH",
  } = orderData;

  if (
    typeof customerName !== "string" ||
    !customerName.trim() ||
    customerName.trim().length > 100
  ) {
    throw createError("Enter a valid customer name");
  }

  if (
    typeof phone !== "string" ||
    !/^[6-9]\d{9}$/.test(phone.trim())
  ) {
    throw createError("Enter a valid mobile number");
  }

  if (!ORDER_TYPES.includes(orderType)) {
    throw createError("Invalid order type");
  }

  if (orderType === "DELIVERY") {
    if (
      typeof deliveryAddress !== "string" ||
      !deliveryAddress.trim() ||
      deliveryAddress.trim().length > 500
    ) {
      throw createError("Enter a valid delivery address");
    }

    if (
      typeof pincode !== "string" ||
      !/^[1-9]\d{5}$/.test(pincode.trim())
    ) {
      throw createError("Enter a valid PIN code");
    }
  }

  if (
    specialInstructions !== undefined &&
    (
      typeof specialInstructions !== "string" ||
      specialInstructions.length > 500
    )
  ) {
    throw createError("Invalid special instructions");
  }

  // Online payment will be implemented later
  // Validate supported payment methods
if (!PAYMENT_METHODS.includes(paymentMethod)) {
  throw createError("Invalid payment method");
}

  const calculatedOrder = calculateOrder(
    items,
    orderType
  );

  const order = await Order.create({
    user: userId,
    ...calculatedOrder,
    orderType,
    customerName: customerName.trim(),
    phone: phone.trim(),

    ...(orderType === "DELIVERY"
      ? {
          deliveryAddress: deliveryAddress.trim(),
          pincode: pincode.trim(),
        }
      : {}),

    specialInstructions:
      specialInstructions?.trim() || "",

    paymentMethod,

paymentProvider:
  paymentMethod === "ONLINE"
    ? "STRIPE"
    : "CASH",

paymentStatus: "PENDING",
payment: null,
paymentExpiresAt: null,
paidAt: null,

status: "PLACED",
currency: "INR",
  });

  return order;
};

module.exports = {
  calculateOrder,
  createOrder,
};