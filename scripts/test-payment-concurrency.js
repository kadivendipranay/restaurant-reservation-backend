require("dotenv").config();

const { randomUUID, randomBytes } = require("node:crypto");

// ========================================
// CONFIGURATION
// ========================================

const TOTAL_REQUESTS = 10;
const REQUEST_TIMEOUT_MS = 30000;

const TRANSACTION_ID_PATTERN =
    /^TXN-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ========================================
// ENVIRONMENT VALIDATION
// ========================================

function validateEnvironment() {

    if (process.env.NODE_ENV === "production") {
        throw new Error(
            "Concurrency testing is restricted to local development"
        );
    }

    const serviceUrl =
        process.env.JAVA_PAYMENT_SERVICE_URL?.trim();

    const serviceToken =
        process.env.PAYMENT_SERVICE_TOKEN;

    if (!serviceUrl) {
        throw new Error(
            "JAVA_PAYMENT_SERVICE_URL is not configured"
        );
    }

    if (
        !serviceToken ||
        !/^[a-fA-F0-9]{64}$/.test(serviceToken)
    ) {
        throw new Error(
            "PAYMENT_SERVICE_TOKEN is missing or invalid"
        );
    }

    let url;

    try {
        url = new URL(serviceUrl);
    } catch {
        throw new Error(
            "Invalid Java payment service URL"
        );
    }

    if (
        url.protocol !== "http:" ||
        !["localhost", "127.0.0.1"].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
    ) {
        throw new Error(
            "Only local Java payment service URLs are allowed"
        );
    }

    return {
        baseUrl: `${url.origin}/api/payments`,
        serviceToken
    };
}

// ========================================
// TEST PAYMENT PAYLOAD
// ========================================

// Fresh identifiers for every test execution.
// All concurrent requests share these identifiers.

const payload = {
    paymentAttemptId: randomBytes(12).toString("hex"),
    idempotencyKey: randomUUID(),
    orderId: "ORD-CONCURRENT-1001",
    userId: "USER-101",
    amount: 1299.00,
    currency: "INR"
};

// ========================================
// CREATE PAYMENT TRANSACTION
// ========================================

async function createTransaction(
    requestNumber,
    config
) {

    const startTime = Date.now();

    try {

        const response = await fetch(config.baseUrl, {
            method: "POST",

            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Internal-Service-Token":
                    config.serviceToken
            },

            body: JSON.stringify(payload),

            signal: AbortSignal.timeout(
                REQUEST_TIMEOUT_MS
            ),

            redirect: "error",
            cache: "no-store"
        });

        if (!response.ok) {

            await response.body?.cancel();

            return {
                request: requestNumber,
                status: response.status,
                transactionId: null,
                matchingPayload: false,
                duration: `${Date.now() - startTime} ms`,
                error:
                    response.status === 401 ||
                    response.status === 403
                        ? "Service authentication failed"
                        : `HTTP ${response.status}`
            };
        }

        const contentType =
            response.headers.get("content-type") || "";

        if (!contentType.includes("application/json")) {

            await response.body?.cancel();

            throw new Error(
                "Unexpected response format"
            );
        }

        const data = await response.json();

        const validTransactionId =
            typeof data.transactionId === "string" &&
            TRANSACTION_ID_PATTERN.test(
                data.transactionId
            );

        const matchingPayload =
            data.paymentAttemptId === payload.paymentAttemptId &&
            data.idempotencyKey === payload.idempotencyKey &&
            data.orderId === payload.orderId &&
            data.userId === payload.userId &&
            data.amount === payload.amount &&
            data.currency === payload.currency &&
            data.status === "CREATED";

        return {
            request: requestNumber,

            status: response.status,

            transactionId: validTransactionId
                ? data.transactionId
                : null,

            matchingPayload,

            duration: `${Date.now() - startTime} ms`,

            error:
                validTransactionId && matchingPayload
                    ? null
                    : "Transaction validation failed"
        };

    } catch (error) {

        const timedOut =
            error.name === "TimeoutError" ||
            error.name === "AbortError";

        return {
            request: requestNumber,
            status: "ERROR",
            transactionId: null,
            matchingPayload: false,
            duration: `${Date.now() - startTime} ms`,
            error: timedOut
                ? "Request timed out"
                : error.message
        };
    }
}

// ========================================
// RUN CONCURRENCY TEST
// ========================================

async function runConcurrencyTest() {

    const config = validateEnvironment();

    console.log("\n========================================");
    console.log("RESERVEDINE AUTHENTICATED PAYMENT TEST");
    console.log("========================================");

    console.log(
        "\nService URL:",
        config.baseUrl
    );

    console.log(
        "Internal Authentication:",
        "ENABLED"
    );

    console.log(
        "Payment Attempt ID:",
        payload.paymentAttemptId
    );

    console.log(
        "Idempotency Key:",
        payload.idempotencyKey
    );

    console.log(
        "Total Requests:",
        TOTAL_REQUESTS
    );

    const startTime = Date.now();

    const requests = Array.from(
        { length: TOTAL_REQUESTS },
        (_, index) =>
            createTransaction(index + 1, config)
    );

    const results = await Promise.all(requests);

    console.table(results);

    const successfulRequests = results.filter(
        result =>
            result.status === 201 &&
            result.transactionId !== null &&
            result.matchingPayload &&
            result.error === null
    );

    const uniqueTransactionIds = new Set(
        successfulRequests.map(
            result => result.transactionId
        )
    );

    const failedRequests =
        TOTAL_REQUESTS - successfulRequests.length;

    const authenticationFailures = results.filter(
        result =>
            result.status === 401 ||
            result.status === 403
    ).length;

    // ========================================
    // TEST SUMMARY
    // ========================================

    console.log("\n========== TEST SUMMARY ==========");

    console.log(
        "Total Requests:",
        TOTAL_REQUESTS
    );

    console.log(
        "Successful Requests:",
        successfulRequests.length
    );

    console.log(
        "Failed Requests:",
        failedRequests
    );

    console.log(
        "Authentication Failures:",
        authenticationFailures
    );

    console.log(
        "Unique Transaction IDs:",
        uniqueTransactionIds.size
    );

    console.log(
        "Total Duration:",
        `${Date.now() - startTime} ms`
    );

    const passed =
        successfulRequests.length === TOTAL_REQUESTS &&
        uniqueTransactionIds.size === 1 &&
        authenticationFailures === 0;

    if (passed) {

        console.log(
            "\nAUTHENTICATED API CONCURRENCY TEST PASSED"
        );

        console.log(
            "Transaction ID:",
            [...uniqueTransactionIds][0]
        );

    } else {

        console.error(
            "\nAUTHENTICATED API CONCURRENCY TEST FAILED"
        );

        process.exitCode = 1;
    }

    // ========================================
    // DATABASE VERIFICATION
    // ========================================

    console.log("\n========== MYSQL VERIFICATION ==========");

    console.log(`
SELECT
    transaction_id,
    payment_attempt_id,
    idempotency_key,
    order_id,
    amount,
    status,
    version
FROM payment_transactions
WHERE payment_attempt_id = '${payload.paymentAttemptId}';
`);

    console.log(`
SELECT COUNT(*) AS record_count
FROM payment_transactions
WHERE payment_attempt_id = '${payload.paymentAttemptId}';
`);

    console.log("Expected Database Record Count: 1");
}

// ========================================
// EXECUTION
// ========================================

runConcurrencyTest().catch(error => {

    console.error(
        "\nConcurrency test failed:",
        error.message
    );

    process.exitCode = 1;
});