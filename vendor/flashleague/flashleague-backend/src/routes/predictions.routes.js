const express = require("express");
const { getBoard, getBoardGroup, placePrediction, cancelPrediction, collectPrediction, collectReward, getBacklog, collectBacklog } = require("../controllers/predictions.controller");
const { authenticate } = require("../middleware/auth");
const { uncollectedSummary } = require("../services/predictionNotifyService");

const router = express.Router();

router.get("/board", authenticate, getBoard);
router.get("/board/:leagueId", authenticate, getBoardGroup);
// GET /api/predictions/uncollected → { count, cash, tokens } — sidebar badge:
// WON picks + token rewards still collectable on the board.
router.get("/uncollected", authenticate, async (req, res, next) => {
  try { res.json(await uncollectedSummary(req.user.id)); } catch (err) { next(err); }
});
router.get("/backlog", authenticate, getBacklog);
router.post("/backlog/collect", authenticate, collectBacklog);
router.post("/", authenticate, placePrediction);
router.post("/rewards/:id/collect", authenticate, collectReward);
router.post("/:id/collect", authenticate, collectPrediction);
router.delete("/:id", authenticate, cancelPrediction);

module.exports = router;
