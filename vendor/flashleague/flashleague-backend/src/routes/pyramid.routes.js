const express = require("express");
const c = require("../controllers/pyramid.controller");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/role");

// Admin-only: the league pyramid (Admin → Piramidă).
const router = express.Router();
router.use(authenticate, requireRole("ADMIN"));

router.get("/", c.getOverview);
router.post("/divisions", c.createDivision);
router.patch("/divisions/:id", c.updateDivision);
router.delete("/divisions/:id", c.deleteDivision);
router.post("/divisions/:id/teams", c.createTeams);
router.patch("/teams/:id", c.moveTeam);
router.post("/start-season", c.startSeason);

module.exports = router;
