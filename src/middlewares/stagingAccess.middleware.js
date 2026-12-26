const { timingSafeEqual } = require("node:crypto");

const STAGING_DATABASE = "restaurantdb_cloud_sandbox";
const HEX_TOKEN = /^[a-fA-F0-9]{64}$/;

// Validate configuration before the server connects to MongoDB or listens.
// The existing non-staging application is unaffected.
function createStagingConfiguration(env = process.env) {
  const profile = env.JAVA_PAYMENT_PROFILE || "local-sandbox";
  const deployment = env.RESERVEDINE_DEPLOYMENT || "";
  const isStaging = deployment === "staging";

  if (!["", "local", "production", "staging"].includes(deployment)) {
    throw new Error("Unrecognized ReserveDine deployment");
  }

  if (!["local-sandbox", "cloud-sandbox"].includes(profile)) {
    throw new Error("Unrecognized Java payment profile");
  }

  if (isStaging !== (profile === "cloud-sandbox")) {
    throw new Error("Cloud sandbox requires the explicit staging deployment");
  }

  if (!isStaging) {
    return {
      isStaging: false,
      mongoOptions: {},
      middleware: null,
    };
  }

  if (
    env.NODE_ENV !== "production" ||
    env.PAYMENT_ENGINE !== "JAVA" ||
    env.JAVA_CHECKOUT_ENABLED !== "true" ||
    env.PAYMENT_RECONCILIATION_ENABLED === "true" ||
    !env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")
  ) {
    throw new Error("Invalid cloud staging payment configuration");
  }

  const accessToken = env.STAGING_ACCESS_TOKEN || "";
  const serviceToken = env.PAYMENT_SERVICE_TOKEN || "";
  const jwtSecret = env.JWT_SECRET || "";

  if (
    !HEX_TOKEN.test(accessToken) ||
    !HEX_TOKEN.test(serviceToken) ||
    !HEX_TOKEN.test(jwtSecret) ||
    new Set(
      [accessToken, serviceToken, jwtSecret].map(value => value.toLowerCase())
    ).size !== 3
  ) {
    throw new Error("Staging requires three distinct 64-character hex secrets");
  }

  const expectedToken = Buffer.from(accessToken, "utf8");

  function stagingAccess(req, res, next) {
    const supplied = req.get("X-Staging-Access-Token");

    // Set no-store on both authorized and unauthorized staging responses.
    res.setHeader("Cache-Control", "no-store");

    if (
      typeof supplied !== "string" ||
      !HEX_TOKEN.test(supplied) ||
      !timingSafeEqual(expectedToken, Buffer.from(supplied, "utf8"))
    ) {
      return res.status(401).json({
        success: false,
        message: "Staging access denied",
      });
    }

    // The access credential is only needed at the server boundary.
    // Never pass it to request logging or downstream handlers via req.get().
    delete req.headers["x-staging-access-token"];

    next();
  }

  return {
    isStaging: true,
    // Force staging models to use only this database, regardless of
    // the database component in the MongoDB connection string.
    mongoOptions: { dbName: STAGING_DATABASE },
    middleware: stagingAccess,
  };
}

module.exports = { createStagingConfiguration };
