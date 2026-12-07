const express = require("express");
const { getSettings, patchSettings, getStats, testEmail, systemStatus, getFixtures } = require("../controllers/admin.controller");
const bots = require("../controllers/bots.controller");
const seasonPass = require("../controllers/seasonPass.controller");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/role");

const router = express.Router();

router.get("/settings", authenticate, requireRole("ADMIN"), getSettings);
router.patch("/settings", authenticate, requireRole("ADMIN"), patchSettings);
router.get("/stats", authenticate, requireRole("ADMIN"), getStats);
router.get("/system-status", authenticate, requireRole("ADMIN"), systemStatus);
router.get("/fixtures", authenticate, requireRole("ADMIN"), getFixtures);
router.post("/email-test", authenticate, requireRole("ADMIN"), testEmail);

// Squad-filler bots (Admin → Boți).
router.get("/bots", authenticate, requireRole("ADMIN"), bots.listBots);
router.post("/bots", authenticate, requireRole("ADMIN"), bots.createBots);
router.post("/bots/fill-teams", authenticate, requireRole("ADMIN"), bots.fillTeams);
router.delete("/bots/unassigned", authenticate, requireRole("ADMIN"), bots.deleteUnassigned);
router.patch("/bots/:id/team", authenticate, requireRole("ADMIN"), bots.assignTeam);

// Season Pass (Admin → Season Pass): reward template for the next pass + launch.
router.get("/season-pass", authenticate, requireRole("ADMIN"), seasonPass.adminGet);
router.put("/season-pass/template", authenticate, requireRole("ADMIN"), seasonPass.adminSaveTemplate);
router.delete("/season-pass/template", authenticate, requireRole("ADMIN"), seasonPass.adminResetTemplate);
router.post("/season-pass/launch", authenticate, requireRole("ADMIN"), seasonPass.adminLaunch);

module.exports = router;
