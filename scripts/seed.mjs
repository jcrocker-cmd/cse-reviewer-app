// Seeds the question bank from seeds/*.json into D1.
//
//   node scripts/seed.mjs --check    validate the seed files only
//   node scripts/seed.mjs --local    validate, then write to the local dev database
//   node scripts/seed.mjs --remote   validate, then write to the real D1 database
//
// Add --public-only to load only the sets that are in git (skips seeds/private/), e.g.
//   node scripts/seed.mjs --remote --public-only
// Skipped sets are left exactly as they are in the database (not hidden, not deleted).
//
// One file = one question set. The file name (without .json) is the set id.
// Re-running is safe: existing questions are updated in place, new ones added,
// and questions removed from a file are hidden (active = 0), never deleted,
// so old test reviews keep working. Saved tests and progress are never touched.

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const AREAS = ["verbal_en", "verbal_fil", "analytical", "numerical", "geninfo"];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const seedsDir = path.join(root, "seeds");

const mode = process.argv[2];
if (mode !== "--check" && mode !== "--local" && mode !== "--remote") {
  console.log("Usage: node scripts/seed.mjs --check | --local | --remote  [--public-only]");
  process.exit(1);
}
const publicOnly = process.argv.indexOf("--public-only") !== -1;

// ---------- Load and validate ----------

// Seed files: seeds/*.json (committed) and seeds/private/*.json (git-ignored,
// for third-party reviewer content that must never be published in the repo).
const filePaths = [];
for (const name of fs.readdirSync(seedsDir).filter((n) => n.endsWith(".json")).sort()) {
  filePaths.push(path.join(seedsDir, name));
}
const privateDir = path.join(seedsDir, "private");
if (publicOnly) {
  console.log("--public-only: skipping seeds/private/.");
} else if (fs.existsSync(privateDir)) {
  for (const name of fs.readdirSync(privateDir).filter((n) => n.endsWith(".json")).sort()) {
    filePaths.push(path.join(privateDir, name));
  }
}

// Inactive (retired) sets: a set file moved into seeds/archive/ (sets that are in git) or
// seeds/private/archive/ (git-ignored sets) is not used for now. Its questions are hidden
// (active = 0), never deleted, so old test reviews keep working; moving the file back to
// seeds/ or seeds/private/ makes them active again. (A set that is simply missing is left
// as it is in the database.)
const retiredSetIds = [];
const archiveDirs = [path.join(seedsDir, "archive")];
if (!publicOnly) archiveDirs.push(path.join(privateDir, "archive"));
for (const archiveDir of archiveDirs) {
  if (!fs.existsSync(archiveDir)) continue;
  for (const name of fs.readdirSync(archiveDir).filter((n) => n.endsWith(".json")).sort()) {
    retiredSetIds.push(name.replace(/\.json$/, ""));
  }
}
const sets = [];
const errors = [];
const seenIds = new Map();
const countsByArea = {};
const seenSetIds = new Set();

for (const filePath of filePaths) {
  const file = path.relative(seedsDir, filePath).replace(/\\/g, "/");
  const setId = path.basename(filePath).replace(/\.json$/, "");
  if (!/^[a-z0-9-]+$/.test(setId)) {
    errors.push(file + ": file name must use only lowercase letters, digits and dashes.");
    continue;
  }
  if (seenSetIds.has(setId)) {
    errors.push(file + ": another seed file already uses the name " + setId + ".");
    continue;
  }
  seenSetIds.add(setId);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    errors.push(file + ": not valid JSON (" + error.message + ").");
    continue;
  }
  if (typeof data.source !== "string" || !Array.isArray(data.questions)) {
    errors.push(file + ": needs { \"source\": \"...\", \"questions\": [...] }.");
    continue;
  }

  for (let i = 0; i < data.questions.length; i++) {
    const q = data.questions[i];
    const where = file + " #" + (i + 1) + (q && q.id ? " (" + q.id + ")" : "");
    if (!q || typeof q.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(q.id)) { errors.push(where + ": id must use letters, digits, _ or -."); continue; }
    if (q.id.startsWith("gen-")) errors.push(where + ": ids starting with gen- are reserved for generated items.");
    if (seenIds.has(q.id)) errors.push(where + ": duplicate id, also used in " + seenIds.get(q.id) + ".");
    seenIds.set(q.id, file);
    if (AREAS.indexOf(q.area) === -1) errors.push(where + ": area must be one of " + AREAS.join(", ") + ".");
    if (typeof q.q !== "string" || q.q.trim() === "") errors.push(where + ": question text (q) is missing.");
    if (!Array.isArray(q.choices) || q.choices.length < 2 || q.choices.length > 5) {
      errors.push(where + ": needs 2 to 5 choices.");
    } else {
      if (new Set(q.choices).size !== q.choices.length) errors.push(where + ": has duplicate choices.");
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.choices.length) errors.push(where + ": answer must be a valid choice index (0-based).");
    }
    if (typeof q.why !== "string" || q.why.trim() === "") errors.push(where + ": explanation (why) is missing.");
    countsByArea[q.area] = (countsByArea[q.area] || 0) + 1;
  }
  sets.push({ id: setId, source: data.source, questions: data.questions });
}

if (errors.length > 0) {
  console.log("Seed files have " + errors.length + " problem(s):");
  for (const message of errors) console.log("  - " + message);
  process.exit(1);
}

for (const retiredId of retiredSetIds) {
  if (seenSetIds.has(retiredId)) {
    console.log("Set " + retiredId + " is both in use and in seeds/private/archive/. Keep only one copy.");
    process.exit(1);
  }
}

let total = 0;
for (const set of sets) total += set.questions.length;
console.log("Seed files OK: " + sets.length + " sets, " + total + " questions.");
console.log("By area: " + JSON.stringify(countsByArea));
if (retiredSetIds.length > 0) console.log("Inactive sets (questions hidden): " + retiredSetIds.join(", "));
if (mode === "--check") process.exit(0);

// ---------- Build SQL ----------

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  return "'" + String(value).replace(/'/g, "''") + "'";
}

const now = Date.now();
const lines = [];
for (const set of sets) {
  lines.push(
    "INSERT INTO question_sets (id, source, seeded_at) VALUES (" + sql(set.id) + ", " + sql(set.source) + ", " + now + ")" +
    " ON CONFLICT (id) DO UPDATE SET source = excluded.source, seeded_at = excluded.seeded_at;"
  );
  const ids = [];
  for (const q of set.questions) {
    ids.push(sql(q.id));
    lines.push(
      "INSERT INTO questions (id, set_id, area, topic, question, choices, answer, why, cite, passage, keep_order, active) VALUES (" +
      [
        sql(q.id), sql(set.id), sql(q.area), sql(q.topic || ""), sql(q.q), sql(JSON.stringify(q.choices)),
        sql(q.answer), sql(q.why), sql(q.cite || null), sql(q.passage || null), q.keepOrder ? 1 : 0, 1,
      ].join(", ") +
      ") ON CONFLICT (id) DO UPDATE SET set_id = excluded.set_id, area = excluded.area, topic = excluded.topic," +
      " question = excluded.question, choices = excluded.choices, answer = excluded.answer, why = excluded.why," +
      " cite = excluded.cite, passage = excluded.passage, keep_order = excluded.keep_order, active = 1;"
    );
  }
  // Hide questions that were removed from this file.
  lines.push("UPDATE questions SET active = 0 WHERE set_id = " + sql(set.id) + " AND id NOT IN (" + ids.join(", ") + ");");
}
for (const retiredId of retiredSetIds) {
  lines.push("UPDATE questions SET active = 0 WHERE set_id = " + sql(retiredId) + ";");
}

const tmpDir = path.join(root, ".wrangler");
fs.mkdirSync(tmpDir, { recursive: true });
const sqlFile = path.join(tmpDir, "seed.sql");
fs.writeFileSync(sqlFile, lines.join("\n") + "\n", "utf8");

// ---------- Run ----------

const target = mode === "--remote" ? "--remote" : "--local";
console.log("Writing to the " + (target === "--remote" ? "REMOTE" : "local") + " database…");
execSync('npx wrangler d1 execute cse-review ' + target + ' --yes --file "' + sqlFile + '"', { cwd: root, stdio: "inherit" });
console.log("Seed done.");
