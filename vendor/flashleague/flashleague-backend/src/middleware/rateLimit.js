const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { verifyToken } = require("../utils/jwt");

// Requires app.set("trust proxy", ...) in app.js so the real client IP is
// used instead of the reverse proxy's.
//
// Counters live in process memory: with several API instances each one counts
// on its own, so the effective limit is N x the configured one — still a hard
// cap on spam. Move to a shared store (Redis / rate-limit-postgresql) if the
// API is ever scaled out wide.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Claims from the bearer token, or null. Signature-checked, no DB hit. */
function tokenClaims(req) {
  if (req._rlClaims !== undefined) return req._rlClaims;
  const header = req.headers.authorization || "";
  let claims = null;
  if (header.startsWith("Bearer ")) {
    try { claims = verifyToken(header.slice(7)); } catch { claims = null; }
  }
  req._rlClaims = claims;
  return claims;
}

/** Per-account key for signed-in requests, per-IP (IPv6 /56 subnet) otherwise. */
function userOrIpKey(req) {
  const claims = tokenClaims(req);
  return claims?.sub ? `u:${claims.sub}` : `ip:${ipKeyGenerator(req.ip || "")}`;
}

const isAdmin = (req) => tokenClaims(req)?.role === "ADMIN";

function limiter({ windowMs, limit, message, keyGenerator = userOrIpKey, skip }) {
  return rateLimit({
    windowMs,
    limit,
    keyGenerator,
    skip,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: message, code: "RATE_LIMITED" },
  });
}

/* ---------- public auth endpoints (per IP) ---------- */

// Stricter: the highest-value brute-force target.
const loginLimiter = limiter({
  windowMs: 15 * MINUTE,
  limit: 10,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ""),
  message: "Prea multe încercări de autentificare. Încearcă din nou peste câteva minute.",
});

// Register / password reset / social sign-in — public but lower-value
// targets, still worth capping against spam/enumeration.
const authLimiter = limiter({
  windowMs: 15 * MINUTE,
  limit: 20,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ""),
  message: "Prea multe cereri. Încearcă din nou peste câteva minute.",
});

/* ---------- every write, per account ---------- */

// Backstop on every POST/PUT/PATCH/DELETE under /api: generous enough for
// normal play (training taps, chants, shop clicks), low enough to stop
// scripted abuse. Admins are exempt — bulk admin actions are legitimately bursty.
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const writeLimiter = limiter({
  windowMs: MINUTE,
  limit: 60,
  skip: (req) => !WRITE_METHODS.has(req.method) || isAdmin(req),
  message: "Prea multe acțiuni într-un timp scurt. Așteaptă un minut și încearcă din nou.",
});

/* ---------- user-generated content (spam targets) ---------- */

// Chat messages, DMs, team posts, comments, friend requests: a short burst
// limit plus an hourly ceiling. Applied per route; each route gets its own
// counters through a distinct key prefix.
function contentLimiters(name) {
  const key = (req) => `${name}:${userOrIpKey(req)}`;
  return [
    limiter({ windowMs: MINUTE, limit: 10, keyGenerator: key, skip: isAdmin, message: "Trimiți prea repede — așteaptă puțin." }),
    limiter({ windowMs: HOUR, limit: 200, keyGenerator: key, skip: isAdmin, message: "Ai atins limita de mesaje pe oră. Revino mai târziu." }),
  ];
}

// The contact form emails the admins — keep it tight.
const contactLimiter = limiter({
  windowMs: HOUR,
  limit: 5,
  keyGenerator: (req) => `contact:${userOrIpKey(req)}`,
  message: "Ai trimis deja mai multe mesaje. Încearcă din nou peste o oră.",
});

module.exports = { loginLimiter, authLimiter, writeLimiter, contentLimiters, contactLimiter, userOrIpKey };
