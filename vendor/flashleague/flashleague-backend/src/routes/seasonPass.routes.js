const express = require("express");
const { getMine, claim } = require("../controllers/seasonPass.controller");
const { authenticate } = require("../middleware/auth");

const router = express.Router();

router.use(authenticate);
router.get("/me", getMine);
router.post("/:passId/claim", claim);

module.exports = router;
