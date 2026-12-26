const express = require("express");
const { getHealth } = require("../services/health.service");
const authMiddleware = require("../middlewares/auth.middleware");
const roleMiddleware = require("../middlewares/role.middleware");

const router = express.Router();

// Liveness: the HTTP process can answer, independent of dependencies.
router.get("/live", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ status: "UP" });
});

// Readiness: public callers see only the aggregate state.
router.get("/", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const health = await getHealth();
    res.status(health.status === "UP" ? 200 : 503)
      .json({ status: health.status });
  } catch {
    res.status(503).json({ status: "DOWN" });
  }
});

// Component-level health is available only to authenticated admins.
router.get("/details", authMiddleware, roleMiddleware("ADMIN"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const health = await getHealth();
    res.status(health.status === "UP" ? 200 : 503).json(health);
  } catch {
    res.status(503).json({ status: "DOWN" });
  }
});

module.exports = router;
