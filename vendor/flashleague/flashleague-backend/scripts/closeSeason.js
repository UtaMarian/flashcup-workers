/**
 * Închide sezonul global curent — exact ce face butonul „Încheie sezonul"
 * din panoul de admin (POST /api/seasons/current/close), dar direct pe baza
 * de date, fără API/HTTP (deci fără timeout de request).
 *
 * Folosește DATABASE_URL din .env (sau din mediu). ATENȚIE: scrie pe baza
 * indicată — trofee, arhive, premii, sezon nou, ligi și cupe noi.
 *
 * Utilizare (din folderul backend-ului):
 *   node scripts/closeSeason.js            # doar verifică (dry-run), nu modifică nimic
 *   node scripts/closeSeason.js --yes      # închide efectiv sezonul
 *
 * În container:
 *   podman exec -it flashcup-admin-backend node scripts/closeSeason.js
 *   podman exec -it flashcup-admin-backend node scripts/closeSeason.js --yes
 */
require("dotenv").config();

const prisma = require("../src/config/db");
const seasonService = require("../src/services/seasonService");
const seasonEmail = require("../src/utils/seasonEmail");

function dbTarget() {
  try {
    const u = new URL(process.env.DATABASE_URL);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return "(DATABASE_URL invalid sau lipsă)";
  }
}

async function main() {
  const confirm = process.argv.includes("--yes");

  console.log(`Bază de date: ${dbTarget()}`);

  const readiness = await seasonService.globalSeasonReadiness();
  console.log(`Sezon curent: ${readiness.season.number}`);
  for (const l of readiness.leagues) {
    console.log(`  - ${l.name}: ${l.ready ? "gata" : `NU e gata (${l.reason || "meciuri rămase"})`}`);
  }

  if (!readiness.ready) {
    const blocking = readiness.leagues.filter((l) => !l.ready).map((l) => l.name).join(", ");
    console.error(`\nSezonul NU poate fi închis: ${blocking || "niciun campionat activ"}.`);
    process.exitCode = 1;
    return;
  }

  if (!confirm) {
    console.log("\nDry-run: sezonul poate fi închis. Rulează cu --yes pentru a-l închide efectiv.");
    return;
  }

  console.log("\nÎnchid sezonul... (poate dura câteva minute)");
  const started = Date.now();
  const result = await seasonService.closeGlobalSeason();
  console.log(`Gata în ${((Date.now() - started) / 1000).toFixed(1)} s:`);
  console.log(JSON.stringify(result, null, 2));

  // Same announcement the admin endpoint sends — awaited here so the process
  // doesn't disconnect/exit mid-batch.
  console.log("\nTrimit emailul de anunț pentru noul sezon...");
  const summary = await seasonEmail.notifyNewSeason(result);
  console.log(`Emailuri: ${JSON.stringify(summary)}`);
}

main()
  .catch((err) => {
    console.error("\nEROARE:", err.message || err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
