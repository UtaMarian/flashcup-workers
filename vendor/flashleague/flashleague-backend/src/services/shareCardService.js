// Shareable social cards (Open Graph images, 1200×630 PNG) for a match, a club
// or a player. Each card is an SVG string built from live data, rendered to PNG
// with resvg (no browser, no native build step). Fonts are bundled in
// assets/fonts (Barlow Condensed, OFL): servers and slim containers have none.
//
// buildCard(type, id) → { svg, hash, meta } — cheap (a few DB reads).
// renderPng(svg, hash) → Buffer — the expensive part, memoised by content hash,
// so a card is rendered once per change no matter how often it is shared.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Resvg } = require("@resvg/resvg-js");
const prisma = require("../config/db");
const logger = require("../config/logger");
const { GAME_TIMEZONE } = require("../config/timezone");
const { ovrOf, frameOf } = require("./playerCardService");

const W = 1200;
const H = 630;
const ASSETS = path.join(__dirname, "..", "..", "assets");
const FONT_FILES = ["Regular", "SemiBold", "Bold", "ExtraBold"]
  .map((w) => path.join(ASSETS, "fonts", `BarlowCondensed-${w}.ttf`))
  .filter((f) => fs.existsSync(f));
const FONT = "Barlow Condensed";

const BRAND_LOGO = (() => {
  try { return `data:image/png;base64,${fs.readFileSync(path.join(ASSETS, "brand", "logo.png")).toString("base64")}`; }
  catch { return null; }
})();

const INK = "#0B1420";
const CHALK = "#F5F7F2";
const MIST = "#8FA097";
const AMBER = "#F2A93B";
const RED = "#C4483C";

/* ------------------------------------------------------------------ helpers */

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const HEX_RE = /^#[0-9a-f]{6}$/i;
const color = (c, fallback) => (HEX_RE.test(c || "") ? c : fallback);

/** Rough rendered width of `text` (Barlow Condensed bold ≈ 0.46em/glyph, caps a bit wider). */
function textWidth(text, size) {
  let units = 0;
  for (const ch of String(text)) units += /[A-ZĂÂÎȘȚMW0-9]/.test(ch) ? 0.5 : ch === " " ? 0.22 : 0.43;
  return units * size;
}

/** Largest font size ≤ max (≥ min) that fits `maxWidth`; ellipsis below min. */
function fit(text, maxWidth, max, min) {
  let s = String(text || "");
  let size = max;
  while (size > min && textWidth(s, size) > maxWidth) size -= 2;
  while (s.length > 3 && textWidth(s, size) > maxWidth) s = `${s.slice(0, -2).trimEnd()}…`;
  return { text: s, size };
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 3).toUpperCase();
  return parts.slice(0, 3).map((p) => p[0]).join("").toUpperCase();
}

/** Perceived-lightness pick of a readable ink for text drawn on `bg`. */
function inkOn(bg) {
  const n = parseInt(bg.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? INK : "#FFFFFF";
}

const text = (x, y, s, { size = 28, weight = 700, fill = CHALK, anchor = "start", spacing = 0, opacity } = {}) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${spacing ? ` letter-spacing="${spacing}"` : ""}${opacity != null ? ` opacity="${opacity}"` : ""}>${esc(s)}</text>`;

/* -------------------------------------------------------------- team logos */

// Admin-set logos are data: URIs (uploaded) or https URLs. Remote ones are
// fetched once (small, short timeout) and kept in memory as data URIs.
const logoCache = new Map(); // url → data URI | null
const LOGO_CACHE_MAX = 300;
const LOGO_MAX_BYTES = 600 * 1024;
const IMG_TYPES = /^image\/(png|jpe?g|gif|webp|svg\+xml)$/i;

async function logoDataUri(url) {
  if (!url) return null;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/i.test(url)) return url.length < LOGO_MAX_BYTES * 1.4 ? url : null;
  if (!/^https:\/\//i.test(url)) return null;
  if (logoCache.has(url)) return logoCache.get(url);
  let out = null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: "follow" });
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (res.ok && IMG_TYPES.test(type)) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length <= LOGO_MAX_BYTES) out = `data:${type};base64,${buf.toString("base64")}`;
    }
  } catch (err) {
    logger.debug({ url, err: err.message }, "[share] logo indisponibil");
  }
  if (logoCache.size >= LOGO_CACHE_MAX) logoCache.delete(logoCache.keys().next().value);
  logoCache.set(url, out);
  return out;
}

const SHIELD = "M0 0 H100 V58 C100 88 72 104 50 115 C28 104 0 88 0 58 Z";

/** Club crest centred on (cx, cy), `size` wide: logo on a white tile, or a coloured shield with initials. */
async function crest(team, cx, cy, size) {
  const x = cx - size / 2;
  const y = cy - size / 2;
  if (!team) {
    return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size * 0.14}" fill="#5B6660"/>`
      + text(cx, cy + size * 0.12, "?", { size: size * 0.36, anchor: "middle" });
  }
  const logo = await logoDataUri(team.logoUrl);
  if (logo) {
    const pad = size * 0.09;
    return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size * 0.16}" fill="#FFFFFF"/>`
      + `<image href="${logo}" x="${x + pad}" y="${y + pad}" width="${size - 2 * pad}" height="${size - 2 * pad}" preserveAspectRatio="xMidYMid meet"/>`;
  }
  const c1 = color(team.colorHex, "#1F6F4A");
  const c2 = color(team.colorHex2, null);
  const k = size / 100;
  const clip = `cl${crypto.createHash("md5").update(`${team.id}${cx}`).digest("hex").slice(0, 8)}`;
  const label = initials(team.name);
  const fs_ = label.length >= 3 ? 30 : 38;
  return `<g transform="translate(${x} ${y - size * 0.07}) scale(${k})">`
    + `<clipPath id="${clip}"><path d="${SHIELD}"/></clipPath>`
    + `<path d="${SHIELD}" fill="${c1}"/>`
    + (c2 ? `<rect x="38" y="0" width="24" height="120" fill="${c2}" clip-path="url(#${clip})" opacity="0.9"/>` : "")
    + `<path d="${SHIELD}" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="3.5"/>`
    + `<text x="50" y="${66}" font-family="${FONT}" font-size="${fs_}" font-weight="800" fill="${inkOn(c2 || c1)}" text-anchor="middle" stroke="${c1}" stroke-width="${c2 ? 4 : 0}" paint-order="stroke" letter-spacing="1">${esc(label)}</text>`
    + `</g>`;
}

/* --------------------------------------------------------------- the frame */

function frame(inner, { accent = AMBER } = {}) {
  const pitch = "rgba(255,255,255,0.045)";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<defs>`
    + `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0B1420"/><stop offset="0.55" stop-color="#10291D"/><stop offset="1" stop-color="#0B1420"/></linearGradient>`
    + `<radialGradient id="glow" cx="0.5" cy="0.38" r="0.6"><stop offset="0" stop-color="${accent}" stop-opacity="0.16"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>`
    + `</defs>`
    + `<rect width="${W}" height="${H}" fill="url(#bg)"/>`
    + `<rect width="${W}" height="${H}" fill="url(#glow)"/>`
    // faint pitch markings
    + `<g fill="none" stroke="${pitch}" stroke-width="3"><rect x="40" y="30" width="${W - 80}" height="500" rx="6"/><line x1="${W / 2}" y1="30" x2="${W / 2}" y2="530"/><circle cx="${W / 2}" cy="280" r="92"/><rect x="40" y="160" width="120" height="240"/><rect x="${W - 160}" y="160" width="120" height="240"/></g>`
    + `<rect x="0" y="0" width="${W}" height="8" fill="${accent}"/>`
    + inner
    // footer band
    + `<rect x="0" y="548" width="${W}" height="82" fill="rgba(0,0,0,0.38)"/>`
    + `<rect x="0" y="548" width="${W}" height="2" fill="rgba(255,255,255,0.08)"/>`
    + (BRAND_LOGO ? `<image href="${BRAND_LOGO}" x="40" y="559" width="60" height="60"/>` : "")
    + text(BRAND_LOGO ? 114 : 40, 598, "FLASH CUP", { size: 38, weight: 800, spacing: 3 })
    + text(BRAND_LOGO ? 114 : 40, 620, "flashcup.live", { size: 19, weight: 600, fill: MIST, spacing: 1 })
    + `<rect x="${W - 300}" y="566" width="260" height="48" rx="24" fill="${AMBER}"/>`
    + text(W - 170, 599, "JOACĂ GRATUIT", { size: 26, weight: 800, fill: INK, anchor: "middle", spacing: 2 })
    + `</svg>`;
}

function pill(cx, y, label, { fill = "rgba(255,255,255,0.10)", ink = CHALK, size = 22, padX = 18 } = {}) {
  const w = textWidth(label, size) + padX * 2 + label.length * 1.5;
  return `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${size + 16}" rx="${(size + 16) / 2}" fill="${fill}"/>`
    + text(cx, y + size + 3, label, { size, weight: 700, fill: ink, anchor: "middle", spacing: 1.5 });
}

function tile(x, y, w, label, value, { valueFill = CHALK } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="104" rx="14" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.09)"/>`
    + text(x + w / 2, y + 60, value, { size: 50, weight: 800, fill: valueFill, anchor: "middle" })
    + text(x + w / 2, y + 89, label.toUpperCase(), { size: 18, weight: 700, fill: MIST, anchor: "middle", spacing: 2 });
}

const RESULT_FILL = { W: "#2FA36B", D: "#8FA097", L: RED };
const RESULT_LABEL = { W: "V", D: "E", L: "Î" };

function formRow(x, y, results, size = 40) {
  return results.map((r, i) => {
    const rx = x + i * (size + 10);
    return `<rect x="${rx}" y="${y}" width="${size}" height="${size}" rx="8" fill="${RESULT_FILL[r]}"/>`
      + text(rx + size / 2, y + size * 0.72, RESULT_LABEL[r], { size: size * 0.6, weight: 800, fill: "#FFFFFF", anchor: "middle" });
  }).join("");
}

const fmtKickoff = (d) => new Date(d).toLocaleString("ro-RO", {
  timeZone: GAME_TIMEZONE, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
}).toUpperCase();

/* -------------------------------------------------------------- MATCH card */

/** A result is public once the match is PLAYED and its live replay has ended. */
function isFinal(match) {
  return match.status === "PLAYED" && (!match.liveEndsAt || new Date(match.liveEndsAt) <= new Date());
}

const TEAM_SEL = { select: { id: true, name: true, colorHex: true, colorHex2: true, logoUrl: true, city: true } };

async function matchCard(id) {
  const m = await prisma.match.findUnique({
    where: { id },
    select: {
      id: true, round: true, status: true, scheduledAt: true, homeGoals: true, awayGoals: true,
      penaltyScore: true, bracketRound: true, liveEndsAt: true, homeTeamId: true, awayTeamId: true,
      league: { select: { name: true, type: true } },
      homeTeam: TEAM_SEL, awayTeam: TEAM_SEL,
    },
  });
  if (!m) return null;

  const final = isFinal(m);
  const live = !final && (m.status === "LIVE" || m.status === "PLAYED");
  const goals = final
    ? await prisma.matchEvent.findMany({
      where: { matchId: m.id, type: "GOAL" },
      select: { minute: true, teamId: true, detail: true, scorer: { select: { lastName: true, firstName: true } } },
      orderBy: { minute: "asc" },
    })
    : [];

  const homeName = m.homeTeam?.name || "De stabilit";
  const awayName = m.awayTeam?.name || "De stabilit";
  const stage = m.bracketRound || (m.league?.type === "LIGA" ? `Etapa ${m.round}` : `Runda ${m.round}`);
  const head = fit(`${m.league?.name || "Flash Cup"} · ${stage}`.toUpperCase(), 900, 30, 20);

  let g = text(W / 2, 70, head.text, { size: head.size, weight: 700, fill: AMBER, anchor: "middle", spacing: 3 });
  g += await crest(m.homeTeam, 260, 215, 180);
  g += await crest(m.awayTeam, W - 260, 215, 180);

  const hn = fit(homeName.toUpperCase(), 380, 46, 26);
  const an = fit(awayName.toUpperCase(), 380, 46, 26);
  g += text(260, 372, hn.text, { size: hn.size, weight: 800, anchor: "middle", spacing: 1 });
  g += text(W - 260, 372, an.text, { size: an.size, weight: 800, anchor: "middle", spacing: 1 });

  if (final) {
    g += text(W / 2, 285, `${m.homeGoals ?? 0} : ${m.awayGoals ?? 0}`, { size: 150, weight: 800, anchor: "middle" });
    g += pill(W / 2, 112, "FINAL", { fill: AMBER, ink: INK, size: 22 });
    if (m.penaltyScore) g += text(W / 2, 340, `după penalty-uri ${m.penaltyScore}`, { size: 26, weight: 600, fill: MIST, anchor: "middle" });

    // Scorers under each team: "Popescu 12', 67'" (own goals marked "(ag)").
    const byTeam = (teamId) => {
      const rows = new Map();
      for (const e of goals.filter((x) => x.teamId === teamId)) {
        const own = /own|autogol/i.test(e.detail || "");
        const name = `${e.scorer?.lastName || e.scorer?.firstName || "Gol"}${own ? " (ag)" : ""}`;
        rows.set(name, [...(rows.get(name) || []), `${e.minute}'`]);
      }
      return [...rows].map(([n, mins]) => `${n} ${mins.join(", ")}`);
    };
    const drawScorers = (lines, cx) => {
      const shown = lines.slice(0, 3);
      if (lines.length > 3) shown[2] = `${shown[2].split(" ")[0]} +${lines.length - 2} goluri`;
      return shown.map((l, i) => {
        const t = fit(`• ${l}`, 400, 24, 18);
        return text(cx, 414 + i * 32, t.text, { size: t.size, weight: 600, fill: "#C9D3CC", anchor: "middle" });
      }).join("");
    };
    g += drawScorers(byTeam(m.homeTeamId), 260);
    g += drawScorers(byTeam(m.awayTeamId), W - 260);
  } else if (live) {
    g += text(W / 2, 260, "VS", { size: 120, weight: 800, anchor: "middle", opacity: 0.9 });
    g += pill(W / 2, 112, "● LIVE ACUM", { fill: RED, ink: "#FFFFFF", size: 22 });
    g += text(W / 2, 440, "Intră pe stadion și susține-ți echipa!", { size: 30, weight: 600, fill: "#C9D3CC", anchor: "middle" });
  } else {
    g += text(W / 2, 260, "VS", { size: 120, weight: 800, anchor: "middle", opacity: 0.9 });
    g += pill(W / 2, 300, fmtKickoff(m.scheduledAt), { fill: "rgba(242,169,59,0.16)", ink: AMBER, size: 24 });
    g += text(W / 2, 450, "Cine câștigă? Fă-ți pronosticul în Flash Cup", { size: 30, weight: 600, fill: "#C9D3CC", anchor: "middle" });
  }

  const title = final
    ? `${homeName} ${m.homeGoals ?? 0}–${m.awayGoals ?? 0} ${awayName}`
    : `${homeName} vs ${awayName}`;
  const description = final
    ? `Rezultat final · ${m.league?.name || "Flash Cup"}. Vezi faza cu faza pe Flash Cup.`
    : live
      ? `Meci live acum în ${m.league?.name || "Flash Cup"}. Intră pe stadion!`
      : `${m.league?.name || "Flash Cup"} · ${fmtKickoff(m.scheduledAt).toLowerCase()}. Cine câștigă?`;

  return { svg: frame(g), meta: { title, description, path: `/matches/${m.id}` } };
}

/* --------------------------------------------------------------- TEAM card */

async function teamCard(id) {
  const t = await prisma.team.findUnique({
    where: { id },
    select: { ...TEAM_SEL.select, leagueId: true, league: { select: { name: true, status: true } } },
  });
  if (!t) return null;

  const [squad, trophies, recent, seasonMatches] = await Promise.all([
    prisma.user.findMany({ where: { teamId: t.id, status: "ACTIVE" }, select: { level: true } }),
    // Team silverware only — MVP / Golden Boot awards are individual.
    prisma.trophy.count({ where: { teamId: t.id, competitionType: { notIn: ["MVP_LIGA", "GHETA_AUR"] } } }),
    prisma.match.findMany({
      where: { status: "PLAYED", OR: [{ homeTeamId: t.id }, { awayTeamId: t.id }] },
      orderBy: { scheduledAt: "desc" },
      take: 8,
      select: { homeTeamId: true, homeGoals: true, awayGoals: true, liveEndsAt: true, status: true },
    }),
    t.leagueId
      ? prisma.match.findMany({
        where: { leagueId: t.leagueId, status: "PLAYED", OR: [{ homeTeamId: t.id }, { awayTeamId: t.id }] },
        select: { homeTeamId: true, homeGoals: true, awayGoals: true, liveEndsAt: true, status: true },
      })
      : [],
  ]);

  const resultOf = (mm) => {
    const mine = mm.homeTeamId === t.id ? mm.homeGoals : mm.awayGoals;
    const theirs = mm.homeTeamId === t.id ? mm.awayGoals : mm.homeGoals;
    return mine > theirs ? "W" : mine < theirs ? "L" : "D";
  };
  const form = recent.filter(isFinal).slice(0, 5).map(resultOf).reverse();
  const season = seasonMatches.filter(isFinal).map(resultOf);
  const w = season.filter((r) => r === "W").length;
  const d = season.filter((r) => r === "D").length;
  const l = season.filter((r) => r === "L").length;
  const avgLevel = squad.length ? Math.round(squad.reduce((s, p) => s + (p.level || 0), 0) / squad.length) : 0;

  const accent = color(t.colorHex, AMBER);
  let g = await crest(t, 250, 270, 290);

  const X = 470;
  const nm = fit(t.name.toUpperCase(), 690, 88, 44);
  const sub = [t.city, t.league?.name].filter(Boolean).join(" · ") || "Club Flash Cup";
  g += text(X, 92, "CLUB", { size: 24, weight: 700, fill: AMBER, spacing: 5 });
  g += text(X, 92 + nm.size * 0.95, nm.text, { size: nm.size, weight: 800, spacing: 1 });
  g += text(X, 92 + nm.size * 0.95 + 42, fit(sub, 690, 32, 22).text, { size: 30, weight: 600, fill: MIST });

  const ty = 262;
  const tw = 160;
  g += tile(X, ty, tw, "Jucători", String(squad.length));
  g += tile(X + tw + 16, ty, tw, "Nivel mediu", String(avgLevel));
  g += tile(X + 2 * (tw + 16), ty, tw, "Trofee", String(trophies), { valueFill: AMBER });
  g += tile(X + 3 * (tw + 16), ty, tw, "Sezon V-E-Î", `${w}-${d}-${l}`);

  if (form.length) {
    g += text(X, 430, "FORMĂ", { size: 22, weight: 700, fill: MIST, spacing: 3 });
    g += formRow(X + 90, 400, form, 44);
  }

  return {
    svg: frame(g, { accent }),
    meta: {
      title: `${t.name} · Flash Cup`,
      description: `${sub}. ${squad.length} jucători, ${trophies} trofee${season.length ? `, sezon ${w}V ${d}E ${l}Î` : ""}. Alătură-te clubului!`,
      path: `/club/${t.id}`,
    },
  };
}

/* ------------------------------------------------------------- PLAYER card */

const FRAME_STYLE = {
  BRONZE: ["#E7B98A", "#8A5328", "#2B1708"],
  SILVER: ["#F4F6F8", "#8E979F", "#1D2329"],
  GOLD: ["#FFE9A8", "#B07F14", "#2A1E02"],
  PLATINUM: ["#F4FAFF", "#5E788B", "#13212D"],
  RUBY: ["#FF7A8F", "#4F0614", "#FFF4F6"],
  SAPPHIRE: ["#7FC0FF", "#081E52", "#F2F8FF"],
  DIAMOND: ["#FFFFFF", "#A9D3EE", "#0C2433"],
  ELITE: ["#7B4CC8", "#140632", "#F6EEFF"],
  LEGEND: ["#2B3440", "#0B0E11", "#F5D27A"],
};
const FRAME_RO = {
  BRONZE: "Bronz", SILVER: "Argint", GOLD: "Aur", PLATINUM: "Platină", RUBY: "Rubin",
  SAPPHIRE: "Safir", DIAMOND: "Diamant", ELITE: "Elită", LEGEND: "Legendă",
};

async function playerCard(id) {
  const u = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true, firstName: true, lastName: true, position: true, nationality: true, level: true, status: true,
      shirtNumber: true, shirtName: true,
      attrSpeed: true, attrTechnique: true, attrPassing: true, attrPhysical: true, attrDefense: true, attrAttack: true,
      team: TEAM_SEL,
    },
  });
  if (!u || u.status !== "ACTIVE") return null;

  const season = await prisma.season.findFirst({ where: { status: { in: ["ACTIVE", "OFF_SEASON"] } }, select: { startedAt: true } });
  const [agg, recent] = await Promise.all([
    prisma.matchPlayerRating.aggregate({
      where: { userId: u.id, ...(season ? { createdAt: { gte: season.startedAt } } : {}) },
      _avg: { rating: true }, _sum: { goals: true, assists: true }, _count: true,
    }),
    prisma.matchPlayerRating.findMany({ where: { userId: u.id }, orderBy: { createdAt: "desc" }, take: 5, select: { rating: true } }),
  ]);

  const ovr = ovrOf(u);
  const tier = frameOf(u.level || 1);
  const [c1, c2, ink] = FRAME_STYLE[tier] || FRAME_STYLE.BRONZE;
  const fullName = `${u.firstName || ""} ${u.lastName || ""}`.trim() || "Jucător";
  const shirt = (u.shirtName || u.lastName || "").toUpperCase().slice(0, 12);

  // Left: the collectible card.
  const cx = 80;
  const cy = 46;
  const cw = 300;
  const ch = 440;
  const tc1 = color(u.team?.colorHex, "#1F6F4A");
  const tc2 = color(u.team?.colorHex2, "#FFFFFF");
  let g = `<defs><linearGradient id="pc" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>`
    + `<rect x="${cx - 6}" y="${cy - 6}" width="${cw + 12}" height="${ch + 12}" rx="30" fill="rgba(0,0,0,0.35)"/>`
    + `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="26" fill="url(#pc)"/>`
    + `<rect x="${cx + 6}" y="${cy + 6}" width="${cw - 12}" height="${ch - 12}" rx="22" fill="none" stroke="${ink}" stroke-opacity="0.25" stroke-width="2"/>`
    + text(cx + 30, cy + 92, String(ovr), { size: 92, weight: 800, fill: ink })
    + text(cx + 34, cy + 128, u.position || "—", { size: 32, weight: 800, fill: ink, spacing: 1 })
    + text(cx + cw - 28, cy + 56, (u.nationality || "").toUpperCase(), { size: 26, weight: 700, fill: ink, anchor: "end", opacity: 0.75 })
    // shirt back in club colours
    + `<g transform="translate(${cx + 55} ${cy + 140}) scale(6)"><path d="M12 3 L20 3 L28 7 L25 14 L22 12 L22 31 L10 31 L10 12 L7 14 L4 7 Z" fill="${tc1}" stroke="rgba(0,0,0,0.35)" stroke-width="0.5"/><path d="M13 3 Q16 6.5 19 3" fill="none" stroke="${tc2}" stroke-width="1.1"/><path d="M4.6 8.2 L7.6 13.2 M27.4 8.2 L24.4 13.2" stroke="${tc2}" stroke-width="1.1"/></g>`
    + text(cx + cw / 2, cy + 248, fit(shirt, 120, 24, 14).text, { size: fit(shirt, 120, 24, 14).size, weight: 800, fill: inkOn(tc1), anchor: "middle", spacing: 1 })
    + text(cx + cw / 2, cy + 318, u.shirtNumber != null ? String(u.shirtNumber) : "", { size: 66, weight: 800, fill: inkOn(tc1), anchor: "middle" })
    + text(cx + cw / 2, cy + ch - 34, `${FRAME_RO[tier].toUpperCase()} · NV. ${u.level || 1}`, { size: 26, weight: 800, fill: ink, anchor: "middle", spacing: 2 });

  // Right: identity + season numbers.
  const X = 450;
  const nm = fit(fullName.toUpperCase(), 710, 80, 42);
  g += text(X, 92, "JUCĂTOR", { size: 24, weight: 700, fill: AMBER, spacing: 5 });
  g += text(X, 92 + nm.size * 0.95, nm.text, { size: nm.size, weight: 800, spacing: 1 });
  const ty0 = 92 + nm.size * 0.95 + 24;
  if (u.team) {
    g += await crest(u.team, X + 26, ty0 + 26, 52);
    g += text(X + 66, ty0 + 38, fit(u.team.name, 640, 34, 22).text, { size: 34, weight: 700, fill: "#C9D3CC" });
  } else {
    g += text(X, ty0 + 38, "Agent liber", { size: 34, weight: 700, fill: MIST });
  }

  const apps = agg._count || 0;
  const avg = agg._avg.rating != null ? (agg._avg.rating / 10).toFixed(1) : "–";
  const ty = 280;
  const tw = 165;
  g += tile(X, ty, tw, "Meciuri", String(apps));
  g += tile(X + tw + 16, ty, tw, "Goluri", String(agg._sum.goals || 0), { valueFill: AMBER });
  g += tile(X + 2 * (tw + 16), ty, tw, "Pase decisive", String(agg._sum.assists || 0));
  g += tile(X + 3 * (tw + 16), ty, tw, "Notă medie", avg);

  if (recent.length) {
    g += text(X, 446, "FORMĂ", { size: 22, weight: 700, fill: MIST, spacing: 3 });
    recent.reverse().forEach((r, i) => {
      const v = r.rating / 10;
      const fill = v >= 8 ? "#2FA36B" : v >= 7 ? "#7DBB4A" : v >= 6.5 ? AMBER : RED;
      const rx = X + 90 + i * 84;
      g += `<rect x="${rx}" y="414" width="72" height="44" rx="10" fill="${fill}"/>`
        + text(rx + 36, 446, v.toFixed(1), { size: 28, weight: 800, fill: "#FFFFFF", anchor: "middle" });
    });
  }

  return {
    svg: frame(g, { accent: c1 === "#FFFFFF" ? AMBER : c1 }),
    meta: {
      title: `${fullName} · OVR ${ovr} · Flash Cup`,
      description: `${u.position || "Jucător"}${u.team ? ` la ${u.team.name}` : ""} · nivel ${u.level || 1}. Sezon: ${apps} meciuri, ${agg._sum.goals || 0} goluri, ${agg._sum.assists || 0} pase decisive.`,
      path: `/player/${u.id}`,
    },
  };
}

/* ------------------------------------------------------------------ public */

const BUILDERS = { match: matchCard, team: teamCard, player: playerCard };

/** { svg, hash, meta } or null when the entity doesn't exist (or isn't public). */
async function buildCard(type, id) {
  const build = BUILDERS[type];
  if (!build || !/^[A-Za-z0-9_-]{1,40}$/.test(String(id))) return null;
  const card = await build(String(id));
  if (!card) return null;
  const hash = crypto.createHash("sha1").update(card.svg).digest("hex").slice(0, 16);
  return { ...card, hash };
}

// Rendered PNGs by content hash. ~60–120 KB each; a small LRU is plenty.
const pngCache = new Map();
const PNG_CACHE_MAX = 150;

function renderPng(svg, hash) {
  const hit = pngCache.get(hash);
  if (hit) {
    pngCache.delete(hash);
    pngCache.set(hash, hit);
    return hit;
  }
  const png = new Resvg(svg, {
    fitTo: { mode: "width", value: W },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONT },
  }).render().asPng();
  if (pngCache.size >= PNG_CACHE_MAX) pngCache.delete(pngCache.keys().next().value);
  pngCache.set(hash, png);
  return png;
}

module.exports = { buildCard, renderPng, SHARE_TYPES: Object.keys(BUILDERS), CARD_WIDTH: W, CARD_HEIGHT: H };
