const express = require("express");
const { authenticate } = require("../middleware/auth");
const push = require("../services/pushService");

const router = express.Router();

// GET /api/push/public-key — VAPID public key for PushManager.subscribe().
// { enabled: false } when the server has no VAPID keys configured.
router.get("/public-key", (req, res) => {
  res.json({ enabled: push.isPushEnabled(), publicKey: push.publicKey() });
});

// POST /api/push/subscriptions   { subscription: PushSubscriptionJSON }
router.post("/subscriptions", authenticate, async (req, res, next) => {
  try {
    if (!push.isPushEnabled()) return res.status(503).json({ error: "Notificările push nu sunt disponibile momentan." });
    await push.saveSubscription(req.user.id, req.body?.subscription, req.get("user-agent"));
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// DELETE /api/push/subscriptions   { endpoint }
router.delete("/subscriptions", authenticate, async (req, res, next) => {
  try {
    await push.removeSubscription(req.user.id, req.body?.endpoint);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/push/test — sends a test notification to the caller's devices.
router.post("/test", authenticate, async (req, res, next) => {
  try {
    // store: false — a delivery test, not something to keep in the inbox.
    const out = await push.sendToUsers([req.user.id], {
      title: "Flash Cup",
      body: "Notificările sunt active — te anunțăm înainte de meciurile echipei tale. ⚽",
      url: "/",
      tag: "push-test",
    }, { store: false }); // a delivery test — keep it out of the in-app inbox
    res.json(out);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
