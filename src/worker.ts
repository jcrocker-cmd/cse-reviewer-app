// CSE Mock Exams API.
// The page in public/ is served as a static file; only /api/* reaches this code.
//
//   GET    /api/health                 quick check that the Worker and DB respond
//   GET    /api/questions              the whole active question bank + set names
//   GET    /api/state                  finished tests, the paused test, times-seen counts
//   PUT    /api/progress               save the paused test (replaces the old one)
//   DELETE /api/progress               discard the paused test
//   POST   /api/attempts               save a finished test and clear the paused test
//   GET    /api/attempts/:id/items     every item of one finished test, for review

const AREAS = ["verbal_en", "verbal_fil", "analytical", "numerical", "geninfo"];
const MAX_BODY_BYTES = 1_500_000;

class BadRequest extends Error {}

// ---------- Row shapes (as stored in D1) ----------

type QuestionRow = {
  id: string;
  area: string;
  topic: string;
  question: string;
  choices: string;
  answer: number;
  why: string;
  cite: string | null;
  passage: string | null;
  keep_order: number;
};

type SetRow = {
  source: string;
  count: number;
};

type AttemptRow = {
  id: string;
  size: number;
  started_at: number;
  finished_at: number;
  date_key: string;
  correct: number;
  blank: number;
  total: number;
  percent: number;
  passed: number;
  used_sec: number;
  limit_sec: number;
  timed_out: number;
  by_area: string;
};

type AttemptItemRow = {
  question_id: string;
  area: string;
  topic: string;
  question: string;
  passage: string | null;
  choices: string;
  answer: number;
  pick: number | null;
  why: string;
  cite: string | null;
};

type SeenRow = {
  question_id: string;
  times: number;
};

// ---------- Router ----------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (method === "GET" && path === "/api/health") {
        await env.DB.prepare("SELECT 1").first();
        return json({ ok: true });
      }
      if (method === "GET" && path === "/api/questions") {
        return await getQuestions(env);
      }
      if (method === "GET" && path === "/api/state") {
        return await getState(env);
      }
      if (method === "PUT" && path === "/api/progress") {
        return await saveProgress(request, env);
      }
      if (method === "DELETE" && path === "/api/progress") {
        await env.DB.prepare("DELETE FROM progress WHERE id = 1").run();
        return json({ ok: true });
      }
      if (method === "POST" && path === "/api/attempts") {
        return await saveAttempt(request, env);
      }
      const itemsMatch = path.match(/^\/api\/attempts\/([A-Za-z0-9_-]+)\/items$/);
      if (method === "GET" && itemsMatch) {
        return await getAttemptItems(itemsMatch[1], env);
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof BadRequest) {
        return json({ error: error.message }, 400);
      }
      console.error("Request failed", method, path, error);
      return json({ error: "Server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

// ---------- Handlers ----------

async function getQuestions(env: Env): Promise<Response> {
  const questionResult = await env.DB.prepare(
    `SELECT id, area, topic, question, choices, answer, why, cite, passage, keep_order
       FROM questions
      WHERE active = 1`
  ).all<QuestionRow>();

  const setResult = await env.DB.prepare(
    `SELECT s.source AS source, COUNT(q.id) AS count
       FROM question_sets s
       LEFT JOIN questions q ON q.set_id = s.id AND q.active = 1
      GROUP BY s.id
      ORDER BY s.id`
  ).all<SetRow>();

  const questions = [];
  for (const row of questionResult.results) {
    const question: Record<string, unknown> = {
      id: row.id,
      area: row.area,
      topic: row.topic,
      q: row.question,
      choices: JSON.parse(row.choices),
      answer: row.answer,
      why: row.why,
    };
    if (row.cite) question.cite = row.cite;
    if (row.passage) question.passage = row.passage;
    if (row.keep_order === 1) question.keepOrder = true;
    questions.push(question);
  }

  const sources = [];
  for (const row of setResult.results) {
    sources.push({ name: row.source, count: row.count });
  }

  return json({ questions: questions, sources: sources });
}

async function getState(env: Env): Promise<Response> {
  const results = await env.DB.batch([
    env.DB.prepare("SELECT * FROM attempts ORDER BY started_at"),
    env.DB.prepare("SELECT data FROM progress WHERE id = 1"),
    // Times seen is counted from saved tests, so it can never drift out of sync.
    env.DB.prepare(
      `SELECT question_id, COUNT(*) AS times
         FROM attempt_items
        WHERE question_id NOT LIKE 'gen-%'
        GROUP BY question_id`
    ),
  ]);

  const attemptRows = results[0].results as AttemptRow[];
  const progressRows = results[1].results as { data: string }[];
  const seenRows = results[2].results as SeenRow[];

  const attempts = [];
  for (const row of attemptRows) {
    attempts.push(attemptFromRow(row));
  }

  let progress = null;
  if (progressRows.length > 0) {
    progress = JSON.parse(progressRows[0].data);
  }

  const seen: Record<string, number> = {};
  for (const row of seenRows) {
    seen[row.question_id] = row.times;
  }

  return json({ attempts: attempts, progress: progress, seen: seen });
}

async function saveProgress(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!isObject(body)) throw new BadRequest("Progress must be an object.");
  if (typeof body.id !== "string") throw new BadRequest("Progress needs an id.");
  if (!Array.isArray(body.items) || body.items.length === 0) throw new BadRequest("Progress needs items.");
  if (!Array.isArray(body.picks) || body.picks.length !== body.items.length) throw new BadRequest("Progress picks must match its items.");
  if (!isNumber(body.limitSec) || !isNumber(body.elapsedSec)) throw new BadRequest("Progress needs limitSec and elapsedSec.");

  const savedAt = Date.now();
  await env.DB.prepare(
    `INSERT INTO progress (id, data, saved_at) VALUES (1, ?1, ?2)
     ON CONFLICT (id) DO UPDATE SET data = excluded.data, saved_at = excluded.saved_at`
  )
    .bind(JSON.stringify(body), savedAt)
    .run();

  return json({ ok: true, savedAt: savedAt });
}

async function saveAttempt(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!isObject(body) || !isObject(body.summary) || !Array.isArray(body.items)) {
    throw new BadRequest("Send { summary, items }.");
  }
  const summary = body.summary;
  const items = body.items;
  validateSummary(summary, items.length);
  for (let i = 0; i < items.length; i++) {
    validateItem(items[i], i);
  }

  // One atomic batch. Safe to retry: a second save of the same test changes nothing.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO attempts
         (id, size, started_at, finished_at, date_key, correct, blank, total,
          percent, passed, used_sec, limit_sec, timed_out, by_area)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
       ON CONFLICT (id) DO NOTHING`
    ).bind(
      summary.id,
      summary.size,
      summary.startedAt,
      summary.finishedAt,
      summary.dateKey,
      summary.correct,
      summary.blank,
      summary.total,
      summary.percent,
      summary.passed ? 1 : 0,
      summary.usedSec,
      summary.limitSec,
      summary.timedOut ? 1 : 0,
      JSON.stringify(summary.byArea)
    ),
    // All items in one statement: the items array is passed as a JSON string and
    // SQLite's json_each() turns it into rows (key = position, value = the item).
    env.DB.prepare(
      `INSERT OR IGNORE INTO attempt_items
         (attempt_id, position, question_id, area, topic, question, passage,
          choices, answer, pick, why, cite)
       SELECT ?1,
              CAST(item.key AS INTEGER),
              json_extract(item.value, '$.id'),
              json_extract(item.value, '$.area'),
              COALESCE(json_extract(item.value, '$.topic'), ''),
              json_extract(item.value, '$.q'),
              json_extract(item.value, '$.passage'),
              json_extract(item.value, '$.choices'),
              json_extract(item.value, '$.answer'),
              json_extract(item.value, '$.pick'),
              COALESCE(json_extract(item.value, '$.why'), ''),
              json_extract(item.value, '$.cite')
         FROM json_each(?2) AS item`
    ).bind(summary.id, JSON.stringify(items)),
    env.DB.prepare("DELETE FROM progress WHERE id = 1"),
  ]);

  return json({ ok: true, id: summary.id });
}

async function getAttemptItems(attemptId: string, env: Env): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT question_id, area, topic, question, passage, choices, answer, pick, why, cite
       FROM attempt_items
      WHERE attempt_id = ?1
      ORDER BY position`
  )
    .bind(attemptId)
    .all<AttemptItemRow>();

  if (result.results.length === 0) {
    return json({ error: "No saved answers for this test." }, 404);
  }

  const items = [];
  for (const row of result.results) {
    const item: Record<string, unknown> = {
      id: row.question_id,
      area: row.area,
      topic: row.topic,
      q: row.question,
      choices: JSON.parse(row.choices),
      answer: row.answer,
      pick: row.pick,
      why: row.why,
    };
    if (row.passage) item.passage = row.passage;
    if (row.cite) item.cite = row.cite;
    items.push(item);
  }
  return json({ items: items });
}

// ---------- Validation ----------

function validateSummary(summary: Record<string, unknown>, itemCount: number): void {
  if (typeof summary.id !== "string" || !/^a\d{10,16}$/.test(summary.id)) throw new BadRequest("Summary id is invalid.");
  if (typeof summary.dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(summary.dateKey)) throw new BadRequest("Summary dateKey is invalid.");
  const whole = ["size", "startedAt", "finishedAt", "correct", "blank", "total", "usedSec", "limitSec"];
  for (const field of whole) {
    if (!isWholeNumber(summary[field])) throw new BadRequest("Summary " + field + " must be a whole number.");
  }
  if (!isNumber(summary.percent) || summary.percent < 0 || summary.percent > 100) throw new BadRequest("Summary percent is invalid.");
  if (summary.total !== itemCount) throw new BadRequest("Summary total does not match the number of items.");
  if (!isObject(summary.byArea)) throw new BadRequest("Summary byArea is missing.");
}

function validateItem(item: unknown, index: number): void {
  const label = "Item " + (index + 1);
  if (!isObject(item)) throw new BadRequest(label + " is not an object.");
  if (typeof item.id !== "string") throw new BadRequest(label + " has no id.");
  if (typeof item.area !== "string" || AREAS.indexOf(item.area) === -1) throw new BadRequest(label + " has an unknown area.");
  if (typeof item.q !== "string") throw new BadRequest(label + " has no question.");
  if (!Array.isArray(item.choices) || item.choices.length < 2 || item.choices.length > 5) throw new BadRequest(label + " needs 2 to 5 choices.");
  if (!isWholeNumber(item.answer) || item.answer >= item.choices.length) throw new BadRequest(label + " has an invalid answer.");
  if (item.pick !== null && (!isWholeNumber(item.pick) || item.pick >= item.choices.length)) throw new BadRequest(label + " has an invalid pick.");
}

// ---------- Helpers ----------

function attemptFromRow(row: AttemptRow) {
  return {
    id: row.id,
    size: row.size,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    dateKey: row.date_key,
    correct: row.correct,
    blank: row.blank,
    total: row.total,
    percent: row.percent,
    passed: row.passed === 1,
    usedSec: row.used_sec,
    limitSec: row.limit_sec,
    timedOut: row.timed_out === 1,
    byArea: JSON.parse(row.by_area),
  };
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new BadRequest("Request body is too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest("Request body is not valid JSON.");
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isWholeNumber(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status: status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
