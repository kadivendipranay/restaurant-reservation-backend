const mongoose = require("mongoose");

function getJavaSandboxOrigin() {
  const profile =
    process.env.JAVA_PAYMENT_PROFILE || "local-sandbox";

  if (
    mongoose.connection.readyState !== 1 ||
    !process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_") ||
    !/^[a-fA-F0-9]{64}$/.test(
      process.env.PAYMENT_SERVICE_TOKEN || ""
    )
  ) {
    return null;
  }

  try {
    const url = new URL(
      process.env.JAVA_PAYMENT_SERVICE_URL?.trim()
    );

    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      return null;
    }

    if (profile === "local-sandbox") {
      return (
        process.env.NODE_ENV !== "production" &&
        mongoose.connection.name === "restaurantdb_dev" &&
        [
          "http://localhost:8081",
          "http://127.0.0.1:8081",
        ].includes(url.origin)
      ) ? url.origin : null;
    }

    if (profile === "cloud-sandbox") {
      return (
        process.env.RESERVEDINE_DEPLOYMENT === "staging" &&
        mongoose.connection.name === "restaurantdb_cloud_sandbox" &&
        url.origin ===
          "https://reservedine-payment-service.onrender.com"
      ) ? url.origin : null;
    }

    return null;
  } catch {
    return null;
  }
}

function isJavaSandbox() {
  return getJavaSandboxOrigin() !== null;
}

module.exports = {
  getJavaSandboxOrigin,
  isJavaSandbox,
};