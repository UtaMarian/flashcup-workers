const express = require("express");
const { listForPlayer, vote, listAll, create, update, remove } = require("../controllers/polls.controller");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/role");

const router = express.Router();

router.use(authenticate);

// Players — general polls on the dashboard feed, one vote each
router.get("/", listForPlayer);
router.post("/:id/vote", vote);

// Admin — "Sondaje" panel
router.get("/all", requireRole("ADMIN"), listAll);
router.post("/", requireRole("ADMIN"), create);
router.patch("/:id", requireRole("ADMIN"), update);
router.delete("/:id", requireRole("ADMIN"), remove);

module.exports = router;
