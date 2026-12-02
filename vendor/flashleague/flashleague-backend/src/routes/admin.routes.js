const express = require("express");
const { getSettings, patchSettings, getStats, testEmail, systemStatus, getFixtures } = require("../controllers/admin.controller");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/role");

const router = express.Router();

router.get("/settings", authenticate, requireRole("ADMIN"), getSettings);
router.patch("/settings", authenticate, requireRole("ADMIN"), patchSettings);
router.get("/stats", authenticate, requireRole("ADMIN"), getStats);
router.get("/system-status", authenticate, requireRole("ADMIN"), systemStatus);
router.get("/fixtures", authenticate, requireRole("ADMIN"), getFixtures);
router.post("/email-test", authenticate, requireRole("ADMIN"), testEmail);

module.exports = router;
