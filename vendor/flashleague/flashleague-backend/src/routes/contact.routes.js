const express = require("express");
const { createMessage, listMessages, updateMessage, replyToMessage } = require("../controllers/contact.controller");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/role");
const { contactLimiter } = require("../middleware/rateLimit");

const router = express.Router();

router.use(authenticate);

// Player-facing
router.post("/", contactLimiter, createMessage);

// Admin — "Formulare" panel
router.get("/", requireRole("ADMIN"), listMessages);
router.patch("/:id", requireRole("ADMIN"), updateMessage);
router.post("/:id/reply", requireRole("ADMIN"), replyToMessage);

module.exports = router;
