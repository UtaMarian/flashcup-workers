const express = require("express");
const { getMatch, simulateNow, addChoreography } = require("../controllers/matches.controller");
const { getLive, streamLive, chant, sendChat } = require("../controllers/live.controller");
const { authenticate } = require("../middleware/auth");
const { contentLimiters } = require("../middleware/rateLimit");
const { requireRole } = require("../middleware/role");

const { getTodayShowcase } = require("../controllers/showcase.controller");

const router = express.Router();

router.get("/today", getTodayShowcase); // public — login page showcase (before /:id)
router.get("/:id", getMatch);
router.post("/:id/simulate", authenticate, requireRole("ADMIN"), simulateNow);
router.post("/:id/choreography", authenticate, addChoreography);

// Live broadcast — polled state, chants, match chat.
router.get("/:id/live", authenticate, getLive);
router.get("/:id/live/stream", authenticate, streamLive);
router.post("/:id/chant", authenticate, chant);
router.post("/:id/chat", authenticate, contentLimiters("match-chat"), sendChat);

module.exports = router;
