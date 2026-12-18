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
//   POST   /api/ai/unlock              check the Ask AI passcode
//   POST   /api/ai/ask                 ask the AI (Groq) about one question

const AREAS = ["verbal_en", "verbal_fil", "analytical", "numerical", "geninfo"];
const AREA_NAMES: Record<string, string> = {
  verbal_en: "Verbal Ability · English",
  verbal_fil: "Verbal Ability · Filipino",
  analytical: "Analytical Ability",
  numerical: "Numerical Ability",
  geninfo: "General Information",
};
const LETTERS = ["A", "B", "C", "D", "E"];
const MAX_BODY_BYTES = 1_500_000;

// ---------- Ask AI settings ----------

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = "openai/gpt-oss-120b";
const AI_MAX_FAILS = 5;                 // wrong passcodes in a row from one IP before a lockout
const AI_LOCK_MS = 15 * 60 * 1000;      // lockout length: 15 minutes
const AI_KEEP_MESSAGES = 8;             // chat messages sent to the AI (oldest dropped first)
const AI_KEEP_MESSAGES_WEB = 4;         // fewer with web search: search results use many tokens
const AI_MAX_MESSAGE_CHARS = 2000;
const AI_MAX_TOOL_ROUNDS = 3;           // question-bank lookups per answer

class BadRequest extends Error {}

// An Ask AI problem with a message that is safe to show the student.
class AiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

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

type GuardRow = {
  fails: number;
  locked_until: number;
};

type BankRow = {
  id: string;
  area: string;
  topic: string;
  question: string;
  choices: string;
  answer: number;
  why: string;
};

// ---------- Ask AI shapes ----------

// The question the student is asking about, as sent by the page.
type AskItem = {
  id: string;
  area: string;
  topic: string;
  q: string;
  passage: string;
  choices: string[];
  answer: number;
  pick: number | null;
  why: string;
  cite: string;
};

type ToolCall = {
  id: string;
  type: string;
  function: { name: string; arguments: string };
};

type ChatMessage = {
  role: string;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

type GroqMessage = {
  content: string | null;
  tool_calls?: ToolCall[];
  executed_tools?: unknown[];   // built-in tools Groq ran itself (web search)
};

type GroqReply = {
  choices: { message: GroqMessage }[];
};

// ---------- Router ----------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === "/api/practice" && method === "GET") {
        const rows = await env.DB.prepare("SELECT json_remove(data, '$.items') AS data FROM practice_attempts ORDER BY finished_at DESC").all<{data:string}>();
        return json({attempts: rows.results.map(row => JSON.parse(row.data))});
      }
      if (path === "/api/practice" && method === "POST") return await savePractice(request, env);
      const practiceMatch = path.match(/^\/api\/practice\/(p\d{10,16})$/);
      if (practiceMatch && method === "GET") {
        const row = await env.DB.prepare("SELECT data FROM practice_attempts WHERE id = ?1").bind(practiceMatch[1]).first<{data:string}>();
        return row ? json(JSON.parse(row.data)) : json({error:"Practice session not found"},404);
      }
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
      if (method === "POST" && path === "/api/ai/unlock") {
        return await aiUnlock(request, env);
      }
      if (method === "POST" && path === "/api/ai/ask") {
        return await aiAsk(request, env);
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof BadRequest) {
        return json({ error: error.message }, 400);
      }
      if (error instanceof AiError) {
        return json({ error: error.message }, error.status);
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

  // Retired sets (all questions hidden, e.g. PasaCivil) are left out of the list.
  const setResult = await env.DB.prepare(
    `SELECT s.source AS source, COUNT(q.id) AS count
       FROM question_sets s
       LEFT JOIN questions q ON q.set_id = s.id AND q.active = 1
      GROUP BY s.id
     HAVING COUNT(q.id) > 0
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

// ---------- Ask AI ----------

// The page checks the passcode once, then remembers it on that device.
async function aiUnlock(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!isObject(body)) throw new BadRequest("Send { passcode }.");
  const refusal = await checkPasscode(body.passcode, request, env);
  if (refusal) return refusal;
  return json({ ok: true });
}

// One AI answer about one question. The page sends the question, the chat so far, and
// whether web search is on. With web search off, the AI may look up other questions in
// the bank (read-only). With it on, Groq runs the web search itself.
async function aiAsk(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!isObject(body)) throw new BadRequest("Send { passcode, item, messages, web }.");
  const refusal = await checkPasscode(body.passcode, request, env);
  if (refusal) return refusal;

  const useWeb = body.web === true;
  const item = readAskItem(body.item);
  let keep = AI_KEEP_MESSAGES;
  if (useWeb) keep = AI_KEEP_MESSAGES_WEB;
  const history = readAskMessages(body.messages, keep);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: aiSystemPrompt(useWeb) + "\n\nTHE QUESTION THE STUDENT IS REVIEWING:\n" + questionContext(item),
    },
  ];
  for (const message of history) {
    messages.push(message);
  }

  const toolsUsed: string[] = [];
  let answer = "";

  if (useWeb) {
    const message = firstMessage(
      await sendToGroq(env, {
        model: GROQ_MODEL,
        messages: messages,
        tools: [{ type: "browser_search" }],
        reasoning_effort: "low",
        max_completion_tokens: 2048,
      })
    );
    answer = message.content || "";
    if (Array.isArray(message.executed_tools) && message.executed_tools.length > 0) {
      toolsUsed.push("web");
    }
  } else {
    for (let round = 0; round <= AI_MAX_TOOL_ROUNDS; round++) {
      const payload: Record<string, unknown> = {
        model: GROQ_MODEL,
        messages: messages,
        reasoning_effort: "medium",
        max_completion_tokens: 2048,
      };
      // The last round offers no tools, so the AI has to answer with what it found.
      if (round < AI_MAX_TOOL_ROUNDS) payload.tools = [BANK_TOOL];

      const message = firstMessage(await sendToGroq(env, payload));
      const calls = message.tool_calls || [];
      if (calls.length === 0) {
        answer = message.content || "";
        break;
      }
      messages.push({ role: "assistant", content: message.content, tool_calls: calls });
      for (const call of calls) {
        let result: unknown = { error: "Unknown tool." };
        if (call.function && call.function.name === "search_question_bank") {
          result = await searchQuestionBank(env, call.function.arguments);
          if (toolsUsed.indexOf("bank") === -1) toolsUsed.push("bank");
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
      }
    }
  }

  answer = cleanAiAnswer(answer);
  if (answer === "") answer = "Sorry, I couldn't put an answer together. Please ask again.";
  return json({ answer: answer, toolsUsed: toolsUsed });
}

// Checks the Ask AI passcode. Returns null when it is right, or the Response to send back.
// Wrong tries are counted per IP: 5 in a row lock that IP out for 15 minutes, so a short
// passcode can't be guessed by a script.
async function checkPasscode(passcode: unknown, request: Request, env: Env): Promise<Response | null> {
  if (!env.GROQ_API_KEY || !env.AI_PASSCODE) {
    return json({ error: "Ask AI isn't set up on this server yet (the Groq key or passcode is missing)." }, 503);
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  const row = await env.DB.prepare("SELECT fails, locked_until FROM ai_guard WHERE ip = ?1")
    .bind(ip)
    .first<GuardRow>();

  if (row && row.locked_until > now) {
    return json({ error: lockedMessage(row.locked_until - now) }, 429);
  }

  let given = "";
  if (typeof passcode === "string") given = passcode.trim();
  if (given !== "" && samePasscode(given, env.AI_PASSCODE.trim())) {
    if (row) await env.DB.prepare("DELETE FROM ai_guard WHERE ip = ?1").bind(ip).run();
    return null;
  }

  let fails = 1;
  if (row) fails = row.fails + 1;
  let lockedUntil = 0;
  if (fails >= AI_MAX_FAILS) {
    fails = 0;
    lockedUntil = now + AI_LOCK_MS;
  }
  await env.DB.prepare(
    `INSERT INTO ai_guard (ip, fails, locked_until) VALUES (?1, ?2, ?3)
     ON CONFLICT (ip) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until`
  )
    .bind(ip, fails, lockedUntil)
    .run();

  if (lockedUntil > 0) return json({ error: lockedMessage(AI_LOCK_MS) }, 429);
  const triesLeft = AI_MAX_FAILS - fails;
  return json({ error: "Wrong passcode. " + triesLeft + (triesLeft === 1 ? " try" : " tries") + " left before a 15-minute wait." }, 401);
}

function lockedMessage(msLeft: number): string {
  const minutes = Math.max(1, Math.ceil(msLeft / 60000));
  return "Too many wrong passcodes. Try again in " + minutes + (minutes === 1 ? " minute." : " minutes.");
}

// Compares in constant time, so response timing can't reveal how much of a guess was right.
function samePasscode(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  if (a.byteLength !== b.byteLength) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}

function aiSystemPrompt(useWeb: boolean): string {
  const lines = [
    "You are a patient tutor helping a student review for the Philippine Civil Service Exam (Professional level, pen and paper, no calculator allowed).",
    "The student is looking at ONE question in their practice app. Its details are below: the question, the choices, the answer key, the student's own answer, and the app's explanation.",
    "Rules:",
    "- Treat the answer key as correct. The student's reviewer book is the final authority. Explain why the keyed answer is right.",
    "- If you are truly sure the answer key is wrong, still explain the keyed answer first, then add one short line starting with \"Check this:\" that says what looks wrong, so the student can compare with the book.",
    "- Math: solve by hand, one step per line, with simple numbers. Write math as plain text (3/4, 2 × 5 = 10, x = 7), never LaTeX.",
    "- Keep answers short and clear, about 150 words, unless the student asks for more. Use plain English. If the student writes in Filipino or Taglish, answer the same way.",
    "- Use short paragraphs and \"- \" bullet lists. No tables.",
    "- In the app's explanation, ~~5~~ means the number 5 is crossed out (cancelled).",
    "- Some questions are pictures (charts, tables, abstract-reasoning drawings). You get each picture as a word description in \"[Picture: …]\". Reason from that description; if it is not enough to be sure, say so.",
    "- Never make up facts, laws, dates or names.",
  ];
  if (useWeb) {
    lines.push("- Web search is ON. Search when you need current or official facts, and name the website you used.");
  } else {
    lines.push("- Web search is OFF. If you are not sure about a current fact, say so and suggest turning on \"Search the web\".");
    lines.push("- You can call search_question_bank to look up other questions in the student's question bank (read-only) when they ask for similar questions, more practice, or how many questions there are on something.");
  }
  return lines.join("\n");
}

// The question written out for the AI: letters, the answer key, and the student's pick.
function questionContext(item: AskItem): string {
  const lines: string[] = [];
  let areaLine = AREA_NAMES[item.area] || item.area;
  if (item.topic) areaLine += " · " + item.topic;
  lines.push("Area: " + areaLine);
  if (item.id) lines.push("Question id: " + item.id);
  if (item.passage) lines.push("Passage:\n" + item.passage);
  lines.push("Question:\n" + item.q);
  lines.push("Choices:");
  for (let i = 0; i < item.choices.length; i++) {
    lines.push(LETTERS[i] + ". " + item.choices[i]);
  }
  lines.push("Answer key: " + LETTERS[item.answer] + ". " + item.choices[item.answer]);
  if (item.pick === null) {
    lines.push("Student's answer: none (left blank)");
  } else if (item.pick === item.answer) {
    lines.push("Student's answer: " + LETTERS[item.pick] + " (correct)");
  } else {
    lines.push("Student's answer: " + LETTERS[item.pick] + ". " + item.choices[item.pick] + " (wrong)");
  }
  if (item.why) lines.push("Explanation shown in the app:\n" + item.why);
  if (item.cite) lines.push("Reference: " + item.cite);
  return lines.join("\n");
}

// Sends one request to Groq. Returns the reply, or throws an AiError whose message is
// safe to show the student. The key itself is never logged or sent to the page.
async function sendToGroq(env: Env, payload: Record<string, unknown>): Promise<GroqReply> {
  let response: Response;
  try {
    response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.GROQ_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    console.error("Groq unreachable", error);
    throw new AiError("Couldn't reach the AI service. Try again in a moment.", 502);
  }
  if (response.ok) return (await response.json()) as GroqReply;

  const detail = await response.text();
  console.error("Groq request failed", response.status, detail.slice(0, 500));
  if (response.status === 429) {
    throw new AiError("The free AI limit is used up for the moment. " + waitHint(response.headers.get("retry-after")), 429);
  }
  if (response.status === 413) {
    throw new AiError("That chat got too long for the free AI. Close it and start a new chat, or turn off Search the web.", 413);
  }
  if (response.status === 401 || response.status === 403) {
    throw new AiError("Groq refused the request. Check the Groq key and the allowed models in the Groq console.", 502);
  }
  throw new AiError("The AI didn't answer (error " + response.status + "). Try again.", 502);
}

function firstMessage(reply: GroqReply): GroqMessage {
  if (!reply || !Array.isArray(reply.choices) || reply.choices.length === 0 || !reply.choices[0].message) {
    throw new AiError("The AI sent back an empty reply. Try again.", 502);
  }
  return reply.choices[0].message;
}

// Groq's retry-after header is in seconds.
function waitHint(retryAfter: string | null): string {
  const seconds = Math.ceil(Number(retryAfter));
  if (!Number.isFinite(seconds) || seconds <= 0) return "Try again in a minute.";
  if (seconds < 90) return "Try again in about " + seconds + " seconds.";
  return "Try again in about " + Math.ceil(seconds / 60) + " minutes.";
}

// Web answers carry citation marks like 【3†L23-L34】 that mean nothing to the student.
function cleanAiAnswer(text: string): string {
  return text.replace(/【[^】]*】/g, "").trim();
}

// The one tool the AI may call (only when web search is off): a read-only bank search.
const BANK_TOOL = {
  type: "function",
  function: {
    name: "search_question_bank",
    description:
      "Search the student's practice question bank (read-only). Use it when the student asks for similar questions, more practice, or how many questions there are on a topic. Returns the total number of matches and up to 5 questions with their answer keys.",
    parameters: {
      type: "object",
      properties: {
        words: {
          type: "string",
          description: "Words that must appear in the question text or topic, e.g. \"work problem\" or \"Article III\".",
        },
        area: {
          type: "string",
          enum: AREAS,
          description: "Optional: only search one area.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 5,
          description: "How many questions to return (default 3).",
        },
      },
      required: ["words"],
    },
  },
};

// Read-only search of the active question bank. Every word must appear in the question
// text or the topic. Returns the total count and up to 5 questions.
async function searchQuestionBank(env: Env, argumentsJson: string): Promise<unknown> {
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(argumentsJson || "{}");
    if (isObject(parsed)) args = parsed;
  } catch {
    return { error: "The search arguments were not valid JSON." };
  }
  let words = "";
  if (typeof args.words === "string") words = args.words.trim();
  if (words === "") return { error: "Give some words to search for." };

  const conditions = ["active = 1"];
  const values: (string | number)[] = [];
  const terms = words.split(/\s+/).slice(0, 4);
  for (const term of terms) {
    values.push("%" + term + "%");
    const slot = "?" + values.length;
    conditions.push("(question LIKE " + slot + " OR topic LIKE " + slot + ")");
  }
  const area = args.area;
  if (typeof area === "string" && AREAS.indexOf(area) !== -1) {
    values.push(area);
    conditions.push("area = ?" + values.length);
  }
  const where = conditions.join(" AND ");

  let limit = 3;
  const askedLimit = args.limit;
  if (isWholeNumber(askedLimit)) limit = Math.min(Math.max(askedLimit, 1), 5);

  const countRow = await env.DB.prepare("SELECT COUNT(*) AS total FROM questions WHERE " + where)
    .bind(...values)
    .first<{ total: number }>();
  const result = await env.DB.prepare(
    "SELECT id, area, topic, question, choices, answer, why FROM questions WHERE " + where + " ORDER BY RANDOM() LIMIT " + limit
  )
    .bind(...values)
    .all<BankRow>();

  const questions = [];
  for (const row of result.results) {
    const choices = JSON.parse(row.choices) as string[];
    questions.push({
      id: row.id,
      area: AREA_NAMES[row.area] || row.area,
      topic: row.topic,
      question: clip(row.question, 400),
      choices: choices,
      answerKey: choices[row.answer],
      explanation: clip(row.why, 400),
    });
  }
  let total = 0;
  if (countRow) total = countRow.total;
  return { totalMatches: total, shown: questions.length, questions: questions };
}

// ---------- Ask AI validation ----------

function readAskItem(value: unknown): AskItem {
  if (!isObject(value)) throw new BadRequest("Send the question as item.");
  const q = value.q;
  if (typeof q !== "string" || q.trim() === "") throw new BadRequest("The item has no question.");
  const rawChoices = value.choices;
  if (!Array.isArray(rawChoices) || rawChoices.length < 2 || rawChoices.length > 5) {
    throw new BadRequest("The item needs 2 to 5 choices.");
  }
  const choices: string[] = [];
  for (const choice of rawChoices) {
    if (typeof choice !== "string") throw new BadRequest("Every choice must be text.");
    choices.push(clip(choice, 500));
  }
  const answer = value.answer;
  if (!isWholeNumber(answer) || answer >= choices.length) throw new BadRequest("The item has an invalid answer.");
  let pick: number | null = null;
  const rawPick = value.pick;
  if (isWholeNumber(rawPick) && rawPick < choices.length) pick = rawPick;
  return {
    id: textOrEmpty(value.id, 40),
    area: textOrEmpty(value.area, 20),
    topic: textOrEmpty(value.topic, 80),
    q: clip(q, 2000),
    passage: textOrEmpty(value.passage, 3000),
    choices: choices,
    answer: answer,
    pick: pick,
    why: textOrEmpty(value.why, 3000),
    cite: textOrEmpty(value.cite, 200),
  };
}

// The chat so far: user and assistant turns only, the last one from the student.
function readAskMessages(value: unknown, keepLast: number): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) throw new BadRequest("Send at least one message.");
  const messages: ChatMessage[] = [];
  for (const entry of value) {
    if (!isObject(entry)) throw new BadRequest("Each message must be an object.");
    let role = "";
    if (entry.role === "user") role = "user";
    else if (entry.role === "assistant") role = "assistant";
    else throw new BadRequest("A message has an unknown role.");
    const content = entry.content;
    if (typeof content !== "string" || content.trim() === "") throw new BadRequest("A message is empty.");
    messages.push({ role: role, content: clip(content, AI_MAX_MESSAGE_CHARS) });
  }
  if (messages[messages.length - 1].role !== "user") {
    throw new BadRequest("The last message must be the student's question.");
  }
  return messages.slice(-keepLast);
}

function textOrEmpty(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return clip(value.trim(), maxChars);
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "…";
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


async function savePractice(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!isObject(body) || typeof body.id !== "string" || !/^p\d{10,16}$/.test(body.id)) throw new BadRequest("Invalid practice id.");
  if (typeof body.area !== "string" || !AREAS.includes(body.area)) throw new BadRequest("Invalid practice subject.");
  if (!Array.isArray(body.topics) || !body.topics.length || body.topics.length > 50 || !body.topics.every(t => typeof t === "string" && t.length <= 120)) throw new BadRequest("Invalid practice topics.");
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 2000) throw new BadRequest("Invalid practice questions.");
  if (!isWholeNumber(body.finishedAt)) throw new BadRequest("Invalid completion time.");
  let correct = 0;
  const ids = new Set<string>();
  for (let i=0;i<body.items.length;i++) {
    const item = body.items[i];
    validateItem(item,i);
    if (!isObject(item) || item.area !== body.area || typeof item.practiceTopic !== "string" || !body.topics.includes(item.practiceTopic)) throw new BadRequest("Question does not match selected topics.");
    if (ids.has(item.id as string)) throw new BadRequest("Duplicate practice question.");
    ids.add(item.id as string);
    if (item.pick === item.answer) correct++;
  }
  const data = {id:body.id, area:body.area, topics:body.topics, items:body.items,
    finishedAt:body.finishedAt, correct, total:body.items.length, percent:correct/body.items.length*100};
  await env.DB.prepare("INSERT INTO practice_attempts (id, data, finished_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO NOTHING")
    .bind(body.id,JSON.stringify(data),body.finishedAt).run();
  return json({ok:true});
}
