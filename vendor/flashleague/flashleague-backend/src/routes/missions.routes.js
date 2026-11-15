const express = require("express");
const { getMyMissions, claim, getMyAchievements } = require("../controllers/missions.controller");
const { authenticate } = require("../middleware/auth");

const router = express.Router();

router.use(authenticate);
router.get("/me", getMyMissions);
router.get("/achievements", getMyAchievements);
router.post("/:key/claim", claim);

module.exports = router;
