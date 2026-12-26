const { randomUUID } = require("node:crypto");

function requestLogger(req, res, next) {
  // Generate our own identifier instead of trusting untrusted headers.
  const requestId = randomUUID();
  const start = process.hrtime.bigint();

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  let recorded = false;

  function writeLog(aborted) {
    if (recorded) return;
    recorded = true;

    // Only a route template, never raw URLs, queries, bodies or headers.
    const route = typeof req.route?.path === "string"
      ? req.route.path
      : "(unmatched or middleware)";

    const statusCode = aborted ? null : res.statusCode;
    const record = JSON.stringify({
      timestamp: new Date().toISOString(),
      event: aborted ? "http_request_aborted" : "http_request",
      requestId,
      method: req.method,
      route,
      statusCode,
      durationMs: Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(2)),
    });

    if (aborted || statusCode >= 500) console.warn(record);
    else console.info(record);
  }

  res.once("finish", () => writeLog(false));
  res.once("close", () => {
    if (!res.writableFinished) writeLog(true);
  });

  next();
}

module.exports = requestLogger;
