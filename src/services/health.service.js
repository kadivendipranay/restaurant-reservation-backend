const mongoose = require("mongoose");
const { getJavaSandboxOrigin } = require("./javaPaymentEnvironment");

// ========================================
// CONFIGURATION
// ========================================

const CHECK_TIMEOUT_MS = 2500;
const CACHE_MS = 5000;

let cached = null;
let cachedUntil = 0;
let inFlight = null;
let mongoPing = null;
let previousState = null;

// ========================================
// JAVA HEALTH REQUIREMENT
// ========================================

// Report Java health whenever checkout or reconciliation depends on it,
// including when JAVA was selected but checkout was not enabled.
function javaHealthRequired() {
  return (
    process.env.PAYMENT_ENGINE === "JAVA" ||
    process.env.JAVA_CHECKOUT_ENABLED === "true" ||
    process.env.JAVA_PAYMENT_RECONCILIATION_ENABLED === "true"
  );
}

// ========================================
// MONGODB HEALTH CHECK
// ========================================

async function checkMongo() {
  const connection = mongoose.connection;

  if (connection.readyState !== 1 || !connection.db) {
    return "DOWN";
  }

  // Reuse an outstanding read-only ping instead of starting another
  // if the underlying driver has not returned yet.
  if (!mongoPing) {
    const database = connection.db;

    mongoPing = Promise.resolve()
      .then(() => database.command({ ping: 1 }))
      .then(result =>
        result?.ok === 1 &&
        connection.readyState === 1 &&
        connection.db === database
          ? "UP"
          : "DOWN"
      )
      .catch(() => "DOWN")
      .finally(() => {
        mongoPing = null;
      });
  }

  let timer;

  try {
    // Bound the HTTP health check even during a database network failure.
    // The underlying ping stays single-flight until the driver settles.
    return await Promise.race([
      mongoPing,
      new Promise(resolve => {
        timer = setTimeout(() => resolve("DOWN"), CHECK_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// ========================================
// JAVA PAYMENT SERVICE HEALTH CHECK
// ========================================

async function checkJava() {
  if (!javaHealthRequired()) {
    return "DISABLED";
  }

  if (
    process.env.PAYMENT_ENGINE === "JAVA" &&
    process.env.JAVA_CHECKOUT_ENABLED !== "true"
  ) {
    return "DOWN";
  }

  try {
    // Use the same strict origin, connected database and sandbox
    // configuration checks as checkout, synchronization and reconciliation.
    const origin = getJavaSandboxOrigin();
    const token = process.env.PAYMENT_SERVICE_TOKEN;

    if (!origin || !/^[a-fA-F0-9]{64}$/.test(token || "")) {
      return "DOWN";
    }

    const response = await fetch(new URL("/actuator/health", origin), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Internal-Service-Token": token,
      },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });

    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        // Best-effort cleanup. Never log response content.
      }
      return "DOWN";
    }

    // Spring Boot Actuator can return its own JSON media type.
    const body = await response.json();

    return body?.status === "UP" ? "UP" : "DOWN";
  } catch {
    // A failed request, timeout or invalid JSON is a failed health check.
    // Do not disclose tokens, internal URLs or response content.
    return "DOWN";
  }
}

// ========================================
// COMBINED HEALTH STATE
// ========================================

async function runHealthChecks() {
  const [mongo, java] = await Promise.all([
    checkMongo(),
    checkJava(),
  ]);

  const status =
    mongo === "UP" && (java === "UP" || java === "DISABLED")
      ? "UP"
      : "DOWN";

  const result = {
    status,
    components: {
      mongodb: mongo,
      javaPaymentService: java,
    },
  };

  // Log only state changes, not every probe.
  const currentState = JSON.stringify(result);

  if (currentState !== previousState) {
    previousState = currentState;

    const record = JSON.stringify({
      timestamp: new Date().toISOString(),
      event: "health_status_changed",
      ...result,
    });

    if (status === "UP") {
      console.info(record);
    } else {
      console.warn(record);
    }
  }

  return result;
}

// ========================================
// CACHED HEALTH CHECK
// ========================================

async function getHealth() {
  if (cached && Date.now() < cachedUntil) {
    return cached;
  }

  // Concurrent health requests share one underlying check.
  if (!inFlight) {
    inFlight = runHealthChecks()
      .then(result => {
        cached = result;
        cachedUntil = Date.now() + CACHE_MS;
        return result;
      })
      .finally(() => {
        inFlight = null;
      });
  }

  return inFlight;
}

module.exports = { getHealth };
