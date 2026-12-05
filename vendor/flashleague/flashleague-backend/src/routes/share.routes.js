// Social sharing for a match, a club or a player.
//
//   GET /api/share/:type/:id.png   the 1200×630 card (Open Graph image)
//   GET /api/share/:type/:id       the link people paste on social networks:
//                                  link-preview crawlers (Facebook, WhatsApp,
//                                  X, Telegram…) get a tiny HTML page with the
//                                  Open Graph tags; people are redirected (302)
//                                  to the page in the game.
// :type is match | team | player. `?ref=CODE` (the sharer's invite code) is
// carried over to the game URL, so a sign-up through a share is credited.
const express = require("express");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const logger = require("../config/logger");
const { buildCard, renderPng, SHARE_TYPES, CARD_WIDTH, CARD_HEIGHT } = require("../services/shareCardService");

const router = express.Router();

// Rendering is CPU work; cached by content, but cap anonymous bursts anyway.
router.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ""),
  standardHeaders: "draft-7",
  legacyHeaders: false,
}));

const PREVIEW_BOT_RE = /facebookexternalhit|facebot|meta-externalagent|twitterbot|whatsapp|telegrambot|linkedinbot|slackbot|discordbot|pinterest|redditbot|skypeuripreview|microsoftpreview|embedly|iframely|vkshare|viber|snapchat|tumblr|bitlybot|mastodon|bluesky|cardyb|applebot|googlebot|bingbot|duckduckbot|yandex|google-inspectiontool|outbrain|quora link preview|nuzzel|w3c_validator|chrome-lighthouse/i;
const REF_RE = /^[A-Za-z0-9_-]{4,40}$/;

const appUrl = () => (process.env.APP_URL || "https://flashcup.live").replace(/\/+$/, "");
/** Public origin of this API as the caller reached it (PUBLIC_API_URL overrides). */
const apiOrigin = (req) => (process.env.PUBLIC_API_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");

const escAttr = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function validType(req, res, next) {
  if (!SHARE_TYPES.includes(req.params.type)) return res.status(404).json({ error: "Tip necunoscut." });
  next();
}

router.get("/:type/:id.png", validType, async (req, res, next) => {
  try {
    const card = await buildCard(req.params.type, req.params.id);
    if (!card) return res.status(404).json({ error: "Nu există." });
    const etag = `"${card.hash}"`;
    res.set({
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=600, s-maxage=600",
      ETag: etag,
      // Helmet defaults to same-origin; the game page shows the card as a preview.
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    if (req.get("if-none-match") === etag) return res.status(304).end();
    res.send(renderPng(card.svg, card.hash));
  } catch (err) {
    logger.error({ err, type: req.params.type, id: req.params.id }, "[share] randare eșuată");
    next(err);
  }
});

router.get("/:type/:id", validType, async (req, res, next) => {
  try {
    const ref = REF_RE.test(String(req.query.ref || "")) ? String(req.query.ref) : null;
    const isBot = PREVIEW_BOT_RE.test(req.get("user-agent") || "");
    const card = await buildCard(req.params.type, req.params.id);

    if (!isBot) {
      const target = new URL(card ? card.meta.path : "/", appUrl());
      if (ref) target.searchParams.set("ref", ref);
      res.set("Cache-Control", "no-store");
      return res.redirect(302, target.toString());
    }
    if (!card) return res.status(404).type("html").send("<!doctype html><title>Flash Cup</title><p>Pagina nu există.</p>");

    const origin = apiOrigin(req);
    const shareUrl = `${origin}/api/share/${req.params.type}/${encodeURIComponent(req.params.id)}`;
    // ?v= changes whenever the card does (score, stats…), so networks that cache
    // images per URL pick up the new one.
    const image = `${shareUrl}.png?v=${card.hash}`;
    const gameUrl = `${appUrl()}${card.meta.path}`;
    const fbAppId = process.env.FACEBOOK_APP_ID;
    const { title, description } = card.meta;

    res.set("Cache-Control", "public, max-age=300");
    res.type("html").send(`<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8">
<title>${escAttr(title)}</title>
<meta name="description" content="${escAttr(description)}">
<link rel="canonical" href="${escAttr(gameUrl)}">
<meta property="og:site_name" content="Flash Cup">
<meta property="og:type" content="website">
<meta property="og:locale" content="ro_RO">
<meta property="og:url" content="${escAttr(shareUrl)}">
<meta property="og:title" content="${escAttr(title)}">
<meta property="og:description" content="${escAttr(description)}">
<meta property="og:image" content="${escAttr(image)}">
<meta property="og:image:secure_url" content="${escAttr(image)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${CARD_WIDTH}">
<meta property="og:image:height" content="${CARD_HEIGHT}">
<meta property="og:image:alt" content="${escAttr(title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escAttr(title)}">
<meta name="twitter:description" content="${escAttr(description)}">
<meta name="twitter:image" content="${escAttr(image)}">
${fbAppId ? `<meta property="fb:app_id" content="${escAttr(fbAppId)}">\n` : ""}</head>
<body>
<h1>${escAttr(title)}</h1>
<p>${escAttr(description)}</p>
<p><a href="${escAttr(gameUrl)}">Deschide în Flash Cup</a></p>
</body>
</html>`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
