
const Stripe = require("stripe");

const secretKey = process.env.STRIPE_SECRET_KEY?.trim();

if (!secretKey) {
  throw new Error(
    "STRIPE_SECRET_KEY is missing from environment variables"
  );
}

// Allow only test-mode payments during development
if (!secretKey.startsWith("sk_test_")) {
  throw new Error(
    "Only Stripe test secret keys are currently supported"
  );
}

const stripe = new Stripe(secretKey, {
  maxNetworkRetries: 2,
  timeout: 20000,
});

module.exports = stripe;
