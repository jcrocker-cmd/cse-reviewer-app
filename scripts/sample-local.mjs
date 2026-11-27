// SAMPLE DATA for testing the page. LOCAL database only, never remote.
//
//   node scripts/sample-local.mjs          add sample tests (Nov 1 to today) + one paused test
//   node scripts/sample-local.mjs --clear  remove the sample tests and the paused test
//
// Every sample test has full saved answers, built from the real question bank in seeds/,
// so Review, the calendar, the stats and the trend line all have something to show.
// Results come from a fixed random seed, so every run gives the same data.
// Sample test ids are listed in .wrangler/sample-ids.json so --clear removes only them.

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const idsFile = path.join(root, ".wrangler", "sample-ids.json");
const sqlFile = path.join(root, ".wrangler", "sample.sql");
fs.mkdirSync(path.join(root, ".wrangler"), { recursive: true });

if (process.argv.includes("--remote")) {
  console.log("Refusing: sample data is for the local database only.");
  process.exit(1);
}

function runSql(file) {
  execSync('npx wrangler d1 execute cse-review --local --yes --file "' + file + '"', { cwd: root, stdio: "pipe" });
}

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function deleteOldSampleSql() {
  const lines = ["DELETE FROM progress WHERE id = 1;"];
  if (fs.existsSync(idsFile)) {
    const oldIds = JSON.parse(fs.readFileSync(idsFile, "utf8"));
    if (oldIds.length > 0) {
      const list = oldIds.map(sql).join(", ");
      lines.push("DELETE FROM attempt_items WHERE attempt_id IN (" + list + ");");
      lines.push("DELETE FROM attempts WHERE id IN (" + list + ");");
    }
  }
  return lines;
}

// ---------- Clear ----------

if (process.argv.includes("--clear")) {
  fs.writeFileSync(sqlFile, deleteOldSampleSql().join("\n") + "\n", "utf8");
  runSql(sqlFile);
  fs.writeFileSync(idsFile, "[]");
  console.log("Sample tests and the paused test removed from the local database.");
  process.exit(0);
}

// ---------- Fixed-seed random numbers ----------

let seed = 20261101;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function randInt(min, max) {
  return Math.floor(random() * (max - min + 1)) + min;
}
function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const temp = copy[i];
    copy[i] = copy[j];
    copy[j] = temp;
  }
  return copy;
}

// ---------- Same test mix as the page ----------

const AREAS = [
  { key: "verbal_en", share: 35 },
  { key: "verbal_fil", share: 20 },
  { key: "analytical", share: 40 },
  { key: "numerical", share: 45 },
  { key: "geninfo", share: 30 },
];
const LIMITS = { 170: 11400, 85: 5700, 40: 2700 };

function countsFor(length) {
  const counts = {};
  let assigned = 0;
  for (const area of AREAS) {
    counts[area.key] = Math.round((area.share * length) / 170);
    assigned += counts[area.key];
  }
  counts.numerical += length - assigned;
  return counts;
}

// ---------- Question bank from seeds/ ----------

const bank = [];
for (const file of fs.readdirSync(path.join(root, "seeds")).filter((f) => f.endsWith(".json")).sort()) {
  const data = JSON.parse(fs.readFileSync(path.join(root, "seeds", file), "utf8"));
  for (const q of data.questions) bank.push(q);
}

let genCounter = 0;
function makeNumerical() {
  genCounter++;
  const kind = randInt(0, 2);
  let q;
  let correct;
  let wrong;
  let why;
  if (kind === 0) {
    const pct = [10, 15, 20, 25, 40][randInt(0, 4)];
    const base = randInt(4, 40) * 20;
    correct = (base * pct) / 100;
    wrong = [correct + 10, correct * 2, correct + base / 10 + 1, correct + 5];
    q = "What is " + pct + "% of " + base + "?";
    why = pct + "% of " + base + " = " + pct / 100 + " × " + base + " = " + correct + ".";
  } else if (kind === 1) {
    const a = randInt(12, 39);
    const b = randInt(11, 29);
    correct = a * b;
    wrong = [correct + 10, correct - b, correct + a, correct - 10];
    q = "What is " + a + " × " + b + "?";
    why = a + " × " + b + " = " + correct + ".";
  } else {
    const start = randInt(2, 30);
    const step = randInt(3, 12);
    const terms = [start, start + step, start + 2 * step, start + 3 * step, start + 4 * step];
    correct = start + 5 * step;
    wrong = [correct + 1, correct - 1, correct + step, correct - step];
    q = "What number comes next?\n" + terms.join(", ") + ", ___";
    why = "Add " + step + " each time. The next number is " + correct + ".";
  }
  return { id: "gen-" + genCounter, area: "numerical", topic: kind === 2 ? "Number series" : "Arithmetic", q: q, choices: [String(correct)].concat(wrong.map(String)), answer: 0, why: why };
}

function toItem(q) {
  const order = q.choices.map((_, i) => i);
  const finalOrder = q.keepOrder ? order : shuffle(order);
  const choices = [];
  let answer = 0;
  for (let slot = 0; slot < finalOrder.length; slot++) {
    choices.push(String(q.choices[finalOrder[slot]]));
    if (finalOrder[slot] === q.answer) answer = slot;
  }
  const item = { id: q.id, area: q.area, topic: q.topic || "", q: q.q, choices: choices, answer: answer, why: q.why || "" };
  if (q.passage) item.passage = q.passage;
  if (q.cite) item.cite = q.cite;
  return item;
}

function buildItems(size) {
  const counts = countsFor(size);
  const items = [];
  for (const area of AREAS) {
    const part = [];
    const pool = shuffle(bank.filter((q) => q.area === area.key));
    for (let i = 0; i < pool.length && part.length < counts[area.key]; i++) part.push(toItem(pool[i]));
    while (part.length < counts[area.key]) part.push(toItem(makeNumerical()));
    for (const item of shuffle(part)) items.push(item);
  }
  return items;
}

// ---------- Sample plan: Nov 1 to today ----------
// [day of November, hour, size, target %, timed out?]
// Scores climb from the 50s to the 80s; numerical stays the weakest area.

const plan = [
  [1, 19, 170, 58, false],
  [3, 20, 40, 62, false],
  [5, 19, 170, 63, false],
  [8, 9, 85, 66, false],
  [10, 19, 170, 65, true],
  [12, 20, 170, 69, false],
  [15, 9, 170, 72, false],
  [15, 16, 40, 80, false],
  [17, 19, 85, 74, false],
  [19, 19, 170, 77, false],
  [22, 9, 170, 82, false],
  [24, 19, 170, 79, false],
  [25, 20, 40, 86, false],
  [26, 7, 40, 84, false],
];
const areaBias = { verbal_en: 7, verbal_fil: 4, analytical: 1, numerical: -13, geninfo: 4 };

function dateKey(date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

const now = new Date();
const lines = deleteOldSampleSql();
const ids = [];
const report = [];

for (const [day, hour, size, target, timedOut] of plan) {
  const start = new Date(now.getFullYear(), 10, day, hour, randInt(0, 50), randInt(0, 59));
  if (start.getTime() > now.getTime()) continue; // never create tests in the future
  const limitSec = LIMITS[size];
  const items = buildItems(size);

  // Answer each item: right with the area's target rate, else a wrong choice.
  // A timed-out test leaves its last items blank; others leave a few blanks.
  const blanksAtEnd = timedOut ? 14 : 0;
  const randomBlanks = timedOut ? 0 : randInt(0, 3);
  let correct = 0;
  let blank = 0;
  const byArea = {};
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!byArea[item.area]) byArea[item.area] = { c: 0, t: 0 };
    byArea[item.area].t++;
    const isBlank = i >= items.length - blanksAtEnd || (randomBlanks > 0 && random() < randomBlanks / items.length);
    if (isBlank) {
      item.pick = null;
      blank++;
      continue;
    }
    const rate = Math.max(5, Math.min(98, target + areaBias[item.area])) / 100;
    if (random() < rate) {
      item.pick = item.answer;
      correct++;
      byArea[item.area].c++;
    } else {
      item.pick = (item.answer + randInt(1, item.choices.length - 1)) % item.choices.length;
    }
  }

  const usedSec = timedOut ? limitSec : Math.round(limitSec * (0.72 + random() * 0.24));
  const startedAt = start.getTime();
  const finishedAt = startedAt + usedSec * 1000;
  const percent = Math.round((correct / size) * 1000) / 10;
  const id = "a" + startedAt;
  ids.push(id);
  report.push(dateKey(new Date(finishedAt)) + "  " + String(size).padStart(3) + " items  " + percent.toFixed(1) + "%" + (percent >= 80 ? "  PASSED" : "") + (timedOut ? "  (time up)" : ""));

  lines.push(
    "INSERT INTO attempts (id, size, started_at, finished_at, date_key, correct, blank, total, percent, passed, used_sec, limit_sec, timed_out, by_area) VALUES (" +
    [sql(id), size, startedAt, finishedAt, sql(dateKey(new Date(finishedAt))), correct, blank, size, percent, percent >= 80 ? 1 : 0, usedSec, limitSec, timedOut ? 1 : 0, sql(JSON.stringify(byArea))].join(", ") +
    ");"
  );
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    lines.push(
      "INSERT INTO attempt_items (attempt_id, position, question_id, area, topic, question, passage, choices, answer, pick, why, cite) VALUES (" +
      [sql(id), i, sql(item.id), sql(item.area), sql(item.topic), sql(item.q), sql(item.passage || null), sql(JSON.stringify(item.choices)), item.answer, item.pick === null ? "NULL" : item.pick, sql(item.why), sql(item.cite || null)].join(", ") +
      ");"
    );
  }
}

// ---------- One paused full mock (for Resume / Discard) ----------

const pausedItems = buildItems(170);
const picks = [];
const flags = [];
for (let i = 0; i < pausedItems.length; i++) {
  if (i < 63) {
    picks.push(random() < 0.78 ? pausedItems[i].answer : (pausedItems[i].answer + 1) % pausedItems[i].choices.length);
  } else {
    picks.push(null);
  }
  flags.push(i === 7 || i === 22 || i === 41);
}
const pausedStart = now.getTime() - 3 * 3600 * 1000;
const progress = {
  id: "a" + pausedStart,
  startedAt: pausedStart,
  size: 170,
  limitSec: 11400,
  elapsedSec: 4320,
  current: 63,
  items: pausedItems,
  picks: picks,
  flags: flags,
  savedAt: now.getTime() - 90 * 60 * 1000,
};
lines.push("INSERT INTO progress (id, data, saved_at) VALUES (1, " + sql(JSON.stringify(progress)) + ", " + progress.savedAt + ");");

fs.writeFileSync(sqlFile, lines.join("\n") + "\n", "utf8");
runSql(sqlFile);
fs.writeFileSync(idsFile, JSON.stringify(ids));

console.log("Sample data added to the LOCAL database:");
for (const line of report) console.log("  " + line);
console.log("  + 1 paused full mock (63 of 170 answered, 3 flagged, 1:58:00 left)");
console.log("Reload the page. Remove it any time with: npm run db:sample:clear");
