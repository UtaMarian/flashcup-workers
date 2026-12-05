#!/usr/bin/env node
/*
 * Refreshes the vendored backend copy (vendor/flashleague/flashleague-backend)
 * from a local checkout of flashcup-backend, so the jobs run the same domain
 * code (and Prisma schema) as the deployed API.
 *
 *   node scripts/sync-backend.cjs [path-to-flashcup-backend]   (default ../flashcup-backend)
 *   node scripts/sync-backend.cjs --check                      exit 1 if the copy is stale (CI)
 *
 * Copies every file git tracks in the backend checkout (working-tree content),
 * except render.yaml. Files that exist only in the copy are left alone.
 * Run it whenever the backend changes code the jobs use or the schema, and
 * commit the result together with the jobs change.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const args = process.argv.slice(2);
const check = args.includes("--check");
const src = path.resolve(args.find((a) => !a.startsWith("--")) || path.join(__dirname, "..", "..", "flashcup-backend"));
const dest = path.join(__dirname, "..", "vendor", "flashleague", "flashleague-backend");
const SKIP = new Set(["render.yaml"]);

if (!fs.existsSync(path.join(src, "prisma", "schema.prisma"))) {
  console.error(`Not a flashcup-backend checkout: ${src}`);
  process.exit(2);
}

const files = execFileSync("git", ["ls-files"], { cwd: src, encoding: "utf8" })
  .split("\n").filter(Boolean).filter((f) => !SKIP.has(f));

const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: src, encoding: "utf8" }).trim();
const stale = [];
for (const f of files) {
  const from = path.join(src, f);
  if (!fs.existsSync(from)) continue; // deleted in the working tree
  const to = path.join(dest, f);
  const data = fs.readFileSync(from);
  if (fs.existsSync(to) && fs.readFileSync(to).equals(data)) continue;
  stale.push(f);
  if (!check) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  }
}

if (check) {
  if (stale.length) {
    console.error(`vendor copy is stale vs ${src} (${branch}): ${stale.length} file(s)\n  ` + stale.join("\n  "));
    process.exit(1);
  }
  console.log(`vendor copy is up to date with ${branch}`);
} else {
  console.log(`synced ${stale.length} file(s) from ${src} (${branch})` + (stale.length ? ":\n  " + stale.join("\n  ") : ""));
}
