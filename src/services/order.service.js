
// src/services/order.service.js

const { createHash } = require("crypto");
const Order = require("../models/Order");
const { getMenuItemById } = require("../data/menuData");

// ========================================
// ORDER CONFIGURATION
// ========================================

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

const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ========================================
// COMMON HELPERS
// ========================================

const createError = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const roundAmount = (amount) =>
  Math.round(amount * 100) / 100;

// ========================================
// IDEMPOTENCY KEY VALIDATION
// ========================================

const validateIdempotencyKey = (key) => {
  if (typeof key !== "string") {
    throw createError("Idempotency key is required");
  }

  const normalizedKey = key.trim().toLowerCase();

  if (!IDEMPOTENCY_KEY_PATTERN.test(normalizedKey)) {
    throw createError("Invalid idempotency key");
  }

  return normalizedKey;
};

// ========================================
// NORMALIZE ORDER ITEMS
// ========================================

const normalizeItems = (items) => {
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

  // Sort items to produce a consistent fingerprint,
  // regardless of the order in which items were submitted.
  return Array.from(quantities.entries())
    .map(([foodId, quantity]) => ({
      foodId,
      quantity,
    }))
    .sort((a, b) => a.foodId - b.foodId);
};

// ========================================
// TRUSTED ORDER PRICE CALCULATION
// ========================================

const calculateOrder = (items, orderType) => {
  if (!ORDER_TYPES.includes(orderType)) {
    throw createError("Invalid order type");
  }

  const normalizedItems = normalizeItems(items);

  const validatedItems = [];
  let subtotal = 0;

  for (const { foodId, quantity } of normalizedItems) {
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

// ========================================
// NORMALIZE AND VALIDATE ORDER REQUEST
// ========================================

const normalizeOrderRequest = (orderData) => {
  if (
    !orderData ||
    typeof orderData !== "object" ||
    Array.isArray(orderData)
  ) {
    throw createError("Invalid order request");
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

  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    throw createError("Invalid payment method");
  }

  return {
    items: normalizeItems(items),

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
  };
};

// ========================================
// GENERATE REQUEST FINGERPRINT
// ========================================

const generateRequestFingerprint = (request) =>
  createHash("sha256")
    .update(JSON.stringify(request), "utf8")
    .digest("hex");

// ========================================
// REMOVE INTERNAL IDEMPOTENCY FIELDS
// ========================================

const sanitizeOrder = (order) => {
  const result =
    typeof order.toObject === "function"
      ? order.toObject()
      : { ...order };

  delete result.idempotencyKey;
  delete result.requestFingerprint;

  return result;
};

// ========================================
// FIND EXISTING IDEMPOTENT ORDER
// ========================================

const findExistingOrder = async (
  userId,
  idempotencyKey
) => {
  return Order.findOne({
    user: userId,
    idempotencyKey,
  })
    .select("+requestFingerprint")
    .lean();
};

// ========================================
// VALIDATE EXISTING REQUEST
// ========================================

const resolveExistingOrder = (
  existingOrder,
  requestFingerprint
) => {
  if (
    existingOrder.requestFingerprint !==
    requestFingerprint
  ) {
    throw createError(
      "This checkout request has already been used with different order details.",
      409
    );
  }

  return {
    order: sanitizeOrder(existingOrder),
    reused: true,
  };
};

// ========================================
// DETECT IDEMPOTENCY INDEX CONFLICT
// ========================================

const isIdempotencyConflict = (error) => {
  if (error?.code !== 11000) {
    return false;
  }

  return (
    (
      error.keyPattern?.user === 1 &&
      error.keyPattern?.idempotencyKey === 1
    ) ||
    String(error.message || "").includes(
      "unique_user_order_idempotency"
    )
  );
};

// ========================================
// CREATE ORDER WITH IDEMPOTENCY
// ========================================

const createOrder = async (
  userId,
  orderData,
  rawIdempotencyKey
) => {
  if (!userId) {
    throw createError("Authentication required", 401);
  }

  // 1. Validate the checkout request key.
  const idempotencyKey =
    validateIdempotencyKey(rawIdempotencyKey);

  // 2. Normalize and validate customer input.
  const normalizedRequest =
    normalizeOrderRequest(orderData);

  // 3. Generate a server-controlled fingerprint.
  const requestFingerprint =
    generateRequestFingerprint(normalizedRequest);

  // 4. Check whether this checkout already exists.
  const existingOrder = await findExistingOrder(
    userId,
    idempotencyKey
  );

  if (existingOrder) {
    return resolveExistingOrder(
      existingOrder,
      requestFingerprint
    );
  }

  // 5. Calculate trusted prices only for new orders.
  const calculatedOrder = calculateOrder(
    normalizedRequest.items,
    normalizedRequest.orderType
  );

  try {
    // 6. Create the order.
    // MongoDB's unique compound index protects
    // against concurrent duplicate requests.

    const order = await Order.create({
      user: userId,

      idempotencyKey,
      requestFingerprint,

      ...calculatedOrder,

      orderType: normalizedRequest.orderType,

      customerName: normalizedRequest.customerName,

      phone: normalizedRequest.phone,

      ...(normalizedRequest.orderType === "DELIVERY"
        ? {
            deliveryAddress:
              normalizedRequest.deliveryAddress,

            pincode:
              normalizedRequest.pincode,
          }
        : {}),

      specialInstructions:
        normalizedRequest.specialInstructions,

      paymentMethod:
        normalizedRequest.paymentMethod,

      paymentProvider:
        normalizedRequest.paymentMethod === "ONLINE"
          ? "STRIPE"
          : "CASH",

      paymentStatus: "PENDING",

      payment: null,

      paymentExpiresAt: null,

      paidAt: null,

      status: "PLACED",

      currency: "INR",
    });

    return {
      order: sanitizeOrder(order),
      reused: false,
    };

  } catch (error) {
    // 7. Handle concurrent requests that attempted
    // to create the same order simultaneously.

    if (!isIdempotencyConflict(error)) {
      throw error;
    }

    const concurrentOrder = await findExistingOrder(
      userId,
      idempotencyKey
    );

    if (!concurrentOrder) {
      throw createError(
        "Unable to confirm your checkout request. Retry using the same idempotency key.",
        503
      );
    }

    return resolveExistingOrder(
      concurrentOrder,
      requestFingerprint
    );
  }
};

// ========================================
// EXPORT SERVICES
// ========================================

module.exports = {
  calculateOrder,
  createOrder,
};
