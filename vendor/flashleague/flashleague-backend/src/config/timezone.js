// The game runs on Romanian time: kickoff windows ("16:00-22:00"), the
// prediction "day", daily/weekly missions and season start dates are all
// computed with local-time Date methods (setHours, getDate…). Containers and
// PaaS hosts default to UTC, which shifted every one of those boundaries by
// 2-3 hours. Pin the process time zone before any of that code runs.
//
// Node re-reads process.env.TZ when it changes, so setting it here works as
// long as this module is required first (src/config/db.js does, and every
// entry point loads the DB config). Override with GAME_TIMEZONE / TZ.
const GAME_TIMEZONE = process.env.GAME_TIMEZONE || process.env.TZ || "Europe/Bucharest";
process.env.TZ = GAME_TIMEZONE;

module.exports = { GAME_TIMEZONE };
