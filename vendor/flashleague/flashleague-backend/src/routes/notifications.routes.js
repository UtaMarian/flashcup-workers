// In-app notification inbox (navbar bell). Rows are written by
// pushService.sendToUsers — from the API and from the worker.
const express = require("express");
const { authenticate } = require("../middleware/auth");
const prisma = require("../config/db");

const router = express.Router();
router.use(authenticate);

const SELECT = { id: true, title: true, body: true, url: true, tag: true, readAt: true, createdAt: true };

const unreadCount = (userId) => prisma.notification.count({ where: { userId, readAt: null } });

// GET /api/notifications/unread-count → { count }  (polled by the navbar)
router.get("/unread-count", async (req, res, next) => {
  try {
    res.json({ count: await unreadCount(req.user.id) });
  } catch (err) { next(err); }
});

// GET /api/notifications?limit=30&before=<ISO date> → { notifications, unread, hasMore }
router.get("/", async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const before = req.query.before ? new Date(String(req.query.before)) : null;
    const where = { userId: req.user.id };
    if (before && !Number.isNaN(before.getTime())) where.createdAt = { lt: before };

    const [rows, unread] = await Promise.all([
      prisma.notification.findMany({ where, select: SELECT, orderBy: { createdAt: "desc" }, take: limit + 1 }),
      unreadCount(req.user.id),
    ]);
    res.json({ notifications: rows.slice(0, limit), unread, hasMore: rows.length > limit });
  } catch (err) { next(err); }
});

// POST /api/notifications/read-all → { unread: 0 }
router.post("/read-all", async (req, res, next) => {
  try {
    await prisma.notification.updateMany({ where: { userId: req.user.id, readAt: null }, data: { readAt: new Date() } });
    res.json({ unread: 0 });
  } catch (err) { next(err); }
});

// POST /api/notifications/:id/read → { unread }
router.post("/:id/read", async (req, res, next) => {
  try {
    await prisma.notification.updateMany({ where: { id: req.params.id, userId: req.user.id, readAt: null }, data: { readAt: new Date() } });
    res.json({ unread: await unreadCount(req.user.id) });
  } catch (err) { next(err); }
});

module.exports = router;
