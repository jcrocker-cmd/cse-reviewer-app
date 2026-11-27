// Wipes the LOCAL dev database only, then re-runs migrations and the seed.
// Use it when local test data gets messy. It never touches the real (remote) database.

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localD1 = path.join(root, ".wrangler", "state", "v3", "d1");

if (fs.existsSync(localD1)) {
  fs.rmSync(localD1, { recursive: true, force: true });
  console.log("Deleted local database files.");
} else {
  console.log("No local database yet.");
}

execSync("npx wrangler d1 migrations apply cse-review --local", { cwd: root, stdio: "inherit" });
execSync("node scripts/seed.mjs --local", { cwd: root, stdio: "inherit" });
console.log("Local database reset: empty results, fresh question bank.");
