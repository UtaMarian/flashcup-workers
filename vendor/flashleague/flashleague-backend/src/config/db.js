// Loaded by everything that touches the database (API, seeds, scripts,
// and the flashcup-workers process) — so it's also where the game time zone gets pinned.
require("./timezone");

const { PrismaClient } = require("@prisma/client");

// A single shared Prisma instance, reused across the app (recommended
// pattern to avoid exhausting DB connections in dev with hot reloads).
const prisma = new PrismaClient();

module.exports = prisma;
