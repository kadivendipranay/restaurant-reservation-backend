require("dotenv").config();

const {
  randomBytes,
  randomUUID,
} = require("node:crypto");

const javaPayment = require(
  "../src/services/javaPayment.client"
);

async function testExpiration() {
  const expiresAt = new Date(
    (Math.floor(Date.now() / 1000) + 3600) * 1000
  ).toISOString();

  const request = {
    paymentAttemptId: randomBytes(12).toString("hex"),
    idempotencyKey: randomUUID(),
    orderId: "ORD-NODE-EXPIRY-1001",
    userId: "USER-101",
    amount: 1299,
    currency: "INR",
    expiresAt,
  };

  console.log("Creating Java transaction...");

  const transaction =
    await javaPayment.createTransaction(request);

  console.log("Transaction ID:", transaction.transactionId);
  console.log("Transaction status:", transaction.status);

  console.log("\nInitiating Stripe Checkout...");

  const checkout = await javaPayment.initiateCheckout(
    transaction.transactionId,
    expiresAt
  );

  const timestampsMatch =
    Date.parse(expiresAt) ===
      Date.parse(transaction.expiresAt) &&
    Date.parse(expiresAt) ===
      Date.parse(checkout.expiresAt);

  console.table({
    "Node.js expiration": expiresAt,
    "Java expiration": transaction.expiresAt,
    "Stripe expiration": checkout.expiresAt,
    "Checkout status": checkout.status,
    "Expiration match": timestampsMatch,
  });

  if (!timestampsMatch) {
    throw new Error("Expiration alignment failed");
  }

  console.log("\nPASS: All expiration timestamps match");
}

testExpiration().catch((error) => {
  console.error("TEST FAILED:", error.message);
  process.exitCode = 1;
});