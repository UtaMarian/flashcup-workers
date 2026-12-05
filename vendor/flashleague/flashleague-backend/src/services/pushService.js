// Notifications: in-app inbox (model Notification, navbar bell) + Web Push
// (VAPID). Used by both processes: the API (manager
// elected, transfer offers) and the worker (kickoff reminders).
//
// Configuration — generate a key pair once with `npx web-push generate-vapid-keys`:
//   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY   required; without them push is off
//                                         (the in-app inbox still works)
//   VAPID_SUBJECT                         mailto: or https: contact for push services
//
// Sends never throw: a notification is a nice-to-have and must not break the
// game action that triggered it.
const webpush = require("web-push");
const prisma = require("../config/db");
const logger = require("../config/logger");

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || "";
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || "";
const SUBJECT = process.env.VAPID_SUBJECT || process.env.APP_URL || "https://flashcup.live";

let enabled = false;
if (PUBLIC_KEY && PRIVATE_KEY) {
  try {
    webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
    enabled = true;
  } catch (err) {
    logger.error({ err }, "[push] Chei VAPID invalide — notificările push sunt dezactivate.");
  }
}

const MAX_SUBSCRIPTIONS_PER_USER = 10;
// How long the push service keeps an undelivered notification (device offline).
const DEFAULT_TTL_SEC = 60 * 60;

function isPushEnabled() {
  return enabled;
}

function publicKey() {
  return enabled ? PUBLIC_KEY : null;
}

/** Stores (or re-owns) a browser subscription for `userId`. */
async function saveSubscription(userId, sub, userAgent) {
  const endpoint = String(sub?.endpoint || "");
  const p256dh = String(sub?.keys?.p256dh || "");
  const auth = String(sub?.keys?.auth || "");
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    throw Object.assign(new Error("Abonament push invalid."), { status: 400 });
  }

  const row = await prisma.pushSubscription.upsert({
    where: { endpoint },
    // A browser profile shared by two accounts follows whoever subscribed last.
    update: { userId, p256dh, auth, userAgent: userAgent?.slice(0, 300) || null },
    create: { userId, endpoint, p256dh, auth, userAgent: userAgent?.slice(0, 300) || null },
  });

  // Keep the newest few per user; stale browsers would otherwise pile up.
  const extra = await prisma.pushSubscription.findMany({
    where: { userId }, orderBy: { createdAt: "desc" }, skip: MAX_SUBSCRIPTIONS_PER_USER, select: { id: true },
  });
  if (extra.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
  return row;
}

async function removeSubscription(userId, endpoint) {
  await prisma.pushSubscription.deleteMany({ where: { userId, endpoint: String(endpoint || "") } });
}

const INBOX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

/** Saves one in-app inbox row per user (see model Notification). Never throws. */
async function storeNotifications(userIds, payload) {
  try {
    const users = await prisma.user.findMany({
      where: { id: { in: userIds }, status: "ACTIVE", isBot: false },
      select: { id: true },
    });
    if (!users.length) return;
    const ids = users.map((u) => u.id);
    await prisma.notification.createMany({
      data: ids.map((userId) => ({
        userId,
        title: clip(payload.title, 200) || "Flash Cup",
        body: clip(payload.body, 1000) || "",
        url: payload.url && String(payload.url).startsWith("/") ? clip(payload.url, 300) : null,
        tag: clip(payload.tag, 100),
      })),
    });
    await prisma.notification.deleteMany({
      where: { userId: { in: ids }, createdAt: { lt: new Date(Date.now() - INBOX_RETENTION_MS) } },
    });
  } catch (err) {
    logger.error({ err }, "[notifications] Salvare eșuată");
  }
}

/**
 * Stores the notification in each user's in-app inbox (navbar bell), then —
 * when VAPID keys are configured — sends it as Web Push to every device of
 * every user in `userIds`. `store: false` skips the inbox (push only).
 * payload: { title, body, url?, tag? } — `url` is opened on click (same origin).
 */
async function sendToUsers(userIds, payload, { ttl = DEFAULT_TTL_SEC, store = true } = {}) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return { sent: 0 };

  // Inbox first: it works without VAPID keys or a browser subscription, so
  // every notification reaches the user somewhere.
  if (store) await storeNotifications(ids, payload);
  if (!enabled) return { sent: 0 };

  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { userId: { in: ids }, user: { status: "ACTIVE" } },
    });
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || "/",
      tag: payload.tag || undefined,
    });

    const gone = [];
    const delivered = [];
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: ttl, urgency: "high" });
        delivered.push(s.id);
      } catch (err) {
        // 404/410: the browser dropped the subscription — forget it.
        if (err.statusCode === 404 || err.statusCode === 410) gone.push(s.id);
        else logger.warn({ status: err.statusCode, err: err.body || err.message }, "[push] trimitere eșuată");
      }
    }));

    if (gone.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: gone } } });
    if (delivered.length) await prisma.pushSubscription.updateMany({ where: { id: { in: delivered } }, data: { lastUsedAt: new Date() } });
    return { sent: delivered.length };
  } catch (err) {
    logger.error({ err }, "[push] Eroare");
    return { sent: 0 };
  }
}

/** Fire-and-forget wrapper for request handlers. */
function notifyUsers(userIds, payload, opts) {
  sendToUsers(userIds, payload, opts).catch(() => {});
}

module.exports = { isPushEnabled, publicKey, saveSubscription, removeSubscription, sendToUsers, notifyUsers };
