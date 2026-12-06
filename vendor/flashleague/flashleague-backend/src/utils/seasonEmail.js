// "A new season has started" announcement, emailed to every real player when
// seasonService.startNewSeason() starts the next season (Admin → Piramidă).
// Bilingual (RO + EN) since the app has no per-user language preference.

const prisma = require("../config/db");
const logger = require("../config/logger");
const { sendBulk, escapeHtml } = require("./mailer");

const APP_NAME = "Flash Cup";
const APP_URL = (process.env.APP_URL || "http://localhost:5173").replace(/\/+$/, "");

function buildSeasonEmail(user, result) {
  const n = result.nextSeason;
  const comps = [
    ...result.leaguesContinued.map(l => l.name),
    ...(result.nationalCups || []).map(l => l.name),
    ...result.nationalSupercups.map(l => l.name),
    result.championsCup?.name,
    result.internationalCup?.name,
    result.internationalSupercup?.name,
  ].filter(Boolean);

  const closedRo = result.closedSeason ? `Sezonul ${result.closedSeason} s-a încheiat, iar ` : "";
  const closedEn = result.closedSeason ? `Season ${result.closedSeason} is over and ` : "";
  const subject = `${APP_NAME} — Sezonul ${n} a început! / Season ${n} has started!`;
  const text =
    `Salut, ${user.firstName}!\n\n` +
    `${closedRo}Sezonul ${n} a început. ` +
    `Clasamentele au fost resetate și programul noului sezon este gata — pregătește coregrafiile și susține-ți echipa!\n` +
    (comps.length ? `\nCompetiții noi:\n${comps.map(c => ` • ${c}`).join("\n")}\n` : "") +
    `\nIntră în joc: ${APP_URL}\n\n` +
    `---\n\n` +
    `Hi ${user.firstName}!\n\n` +
    `${closedEn}Season ${n} has started. ` +
    `Standings are reset and the new fixtures are ready — get your choreographies ready and back your team!\n` +
    `\nPlay now: ${APP_URL}\n`;

  const name = escapeHtml(user.firstName);
  const list = comps.length
    ? `<ul style="margin:8px 0 0;padding-left:18px">${comps.map(c => `<li>${escapeHtml(c)}</li>`).join("")}</ul>`
    : "";
  const button = `<p style="margin:20px 0"><a href="${escapeHtml(APP_URL)}" style="background:#1F6F4A;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:700">Intră în joc / Play now</a></p>`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:560px;color:#13212B">` +
    `<h2 style="margin:0 0 12px">⚽ Sezonul ${n} a început!</h2>` +
    `<p>Salut, <b>${name}</b>!</p>` +
    `<p>${closedRo}<b>Sezonul ${n}</b> a început. Clasamentele au fost resetate și programul noului sezon este gata — pregătește coregrafiile și susține-ți echipa!</p>` +
    (list ? `<p><b>Competiții noi:</b></p>${list}` : "") +
    button +
    `<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">` +
    `<h3 style="margin:0 0 8px">Season ${n} has started!</h3>` +
    `<p>Hi <b>${name}</b>! ${closedEn}<b>Season ${n}</b> has started. Standings are reset and the new fixtures are ready.</p>` +
    `</div>`;

  return { to: user.email, subject, text, html };
}

/**
 * Emails every real, active, verified player about the new season. Meant to
 * be called fire-and-forget AFTER the season transaction has committed — it
 * never throws, it logs a summary instead.
 */
async function notifyNewSeason(result) {
  try {
    const users = await prisma.user.findMany({
      where: { isBot: false, status: "ACTIVE", emailVerifiedAt: { not: null } },
      select: { email: true, firstName: true },
    });
    const summary = await sendBulk(users, u => buildSeasonEmail(u, result), { logger });
    logger.info({ season: result.nextSeason, ...summary }, "[season-email] Anunț sezon nou trimis");
    return summary;
  } catch (err) {
    logger.error({ err }, "[season-email] Eroare la trimiterea anunțului de sezon nou");
    return null;
  }
}

/** Recipient count, so the admin response can say how many emails were queued. */
function countRecipients() {
  return prisma.user.count({ where: { isBot: false, status: "ACTIVE", emailVerifiedAt: { not: null } } });
}

module.exports = { notifyNewSeason, countRecipients, buildSeasonEmail };
