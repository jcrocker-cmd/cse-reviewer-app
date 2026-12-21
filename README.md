# CSE Mock Exams

Timed CSE Professional mock exams (150 items, 3h 10m, pause and resume) with a
pass/fail calendar, general average, and score by area.

Runs on **Cloudflare Workers + D1**. The page is one static file; a small API
saves results to D1.

```
public/index.html          the app (HTML + CSS + JS, no build step)
src/worker.ts              the API, /api/*
migrations/                D1 schema (like Laravel migrations)
seeds/*.json               question sets (like seeders); one file = one set
seeds/private/*.json       third-party reviewer sets; git-ignored, never committed
scripts/seed.mjs           loads seeds/ into D1 (validates first)
scripts/reset-local.mjs    wipes and rebuilds the LOCAL database only
wrangler.jsonc             Worker + D1 config
```

## Run locally

```bash
npm install
npm run db:migrate:local     # create tables in the local database
npm run db:seed:local        # load the question bank
npm run dev                  # http://localhost:8787
```

The local database lives in `.wrangler/state/` (git-ignored). It is separate
from the real one; nothing you do locally touches production.

`npm run db:reset:local` wipes local results and re-seeds (stop `npm run dev` first).

## Add questions (e.g. from a reviewer PDF)

1. Add a new file in `seeds/`, e.g. `seeds/consti-01.json`:

   ```json
   {
     "source": "1987 Constitution · Article III",
     "questions": [
       {
         "id": "c1-001",
         "area": "geninfo",
         "topic": "Constitution",
         "q": "Question text",
         "choices": ["Correct answer", "Wrong", "Wrong", "Wrong"],
         "answer": 0,
         "why": "Explanation shown in review.",
         "cite": "Art. III, Sec. 2"
       }
     ]
   }
   ```

   - `area`: `verbal_en`, `verbal_fil`, `analytical`, `numerical`, `geninfo`
   - `answer`: 0-based index into `choices` (choices are shuffled in the test)
   - optional: `passage` (reading text), `cite`, `keepOrder: true` (never shuffle,
     for "No error" / "None of these" items)
   - ids must be unique across all files; never start with `gen-`
   - questions copied from someone else's reviewer (e.g. PasaCivil) go in
     `seeds/private/` instead. That folder is git-ignored, so it never reaches
     GitHub, but the seed script still loads it. Back it up yourself; it is not
     in git. Your own and public-law sets (Constitution, RA text) stay in `seeds/`.

2. `npm run check:seeds` to validate.
3. `npm run db:seed:local`, test, then `npm run db:seed:remote`.

Re-seeding is safe: changed questions update in place, removed ones are hidden
(not deleted), and saved results are never touched.

**Turn a whole set off for now:** move its file into `seeds/archive/` (for sets in
`seeds/`) or `seeds/private/archive/` (for sets in `seeds/private/`), then re-seed.
All its questions become inactive (hidden, not deleted). Move the file back and
re-seed to make them active again. Currently inactive: `consti-full` (the 1987
Constitution set, while studying the book's Constitution questions) and
`pasacivil-mock-01`.

## Deploy

The real D1 database already exists (`cse-review`, region APAC); its id is in
`wrangler.jsonc`. Deploys run from GitHub Actions (`.github/workflows/deploy.yml`),
the same setup as worship-note: every push to `main` type-checks, validates the
seed files, applies new migrations, and deploys the Worker.

The GitHub repo needs two Actions secrets (Settings → Secrets and variables →
Actions): `CLOUDFLARE_API_TOKEN` (a token with Workers Scripts: Edit and D1: Edit)
and `CLOUDFLARE_ACCOUNT_ID`.

Questions are NOT loaded by GitHub (`seeds/private/` is not in git). Load them
from your own PC after `npx wrangler login`:

```bash
npm run db:seed:remote                        # all sets, including seeds/private/
node scripts/seed.mjs --remote --public-only  # only the sets that are in git
```

The app has no login of its own, so anyone with the link can open it. Cloudflare
Access can put an email login in front of it if that is ever needed.

Note: local dev keeps its own SQLite file under `.wrangler/`. It never touches
the real database unless a command says `--remote`.

## Ask AI

After an item is answered (and on every item in the answer review), an **Ask AI**
button opens a chat about that question. It uses Groq's free plan with the model
`openai/gpt-oss-120b`:

- normal questions: the AI sees the question, choices, answer key, your answer and
  the explanation, and may search the question bank read-only;
- **Search the web** on: the same model runs Groq's built-in `browser_search` tool.

It needs two secrets. They are never in git.

```bash
npx wrangler secret put GROQ_API_KEY   # the gsk_… key from console.groq.com
npx wrangler secret put AI_PASSCODE    # the passcode the Ask AI button asks for
```

For local dev, put the same two lines in `.dev.vars` (git-ignored):

```
GROQ_API_KEY=gsk_…
AI_PASSCODE=…
```

The passcode is asked once per device. Five wrong tries from one IP lock Ask AI
for 15 minutes (table `ai_guard`, migration `0002`). Free-plan limits seen on
2026-11-29: 1,000 requests a day, 8,000 tokens a minute (one web search uses about
7,600, so about one web search a minute).

## Checks

```bash
npm run types      # regenerate worker-configuration.d.ts after editing wrangler.jsonc
npm run check      # TypeScript type check of src/
```

## Mock sizes and scoring

| Area | Full | Half | Quick | Weight |
|---|---:|---:|---:|---:|
| Verbal English | 29 | 15 | 8 | Combined Verbal 30% |
| Verbal Filipino | 16 | 8 | 4 | Combined Verbal 30% |
| Analytical | 45 | 22 | 12 | 35% |
| Numerical | 40 | 20 | 11 | 30% |
| General Information | 20 | 10 | 5 | 5% |
| Total | 150 | 75 | 40 | 100% |
| Time | 3h 10m | 1h 35m | 51m | |

Counts are practice estimates. Weights follow the chosen iPassed example.
Each area's correct-answer fraction is multiplied by its weight. English and
Filipino are pooled before applying the Verbal weight. The overall score must
reach 80 to pass. Passing uses the full score precision. Displayed percentages
are truncated to two decimal places to avoid showing 80 for a failing score.

Focus tests use selected-area accuracy, with timers based on 76 seconds per
question rounded up to whole minutes. Existing saved attempts retain their
original scores. In-progress attempts keep their questions and timers, and
use the new scoring when completed. No question bank or saved data is migrated.

Run the scoring and distribution checks with `node --test scripts/exam-rules.test.mjs`.

## Topic practice

The dashboard's Practice by topic button opens untimed practice. Choose one
subject and one or more topic checkboxes, then a question count. Questions
alternate across selected topics and use the existing active written bank.
Answers lock on first selection and show the existing explanation.
Accuracy counts correct answers divided by all questions, including blanks.

Completed practice sessions sync to the separate practice_attempts table through
GET/POST /api/practice and GET /api/practice/:id. They never enter mock attempts,
mock progress, times-seen counts, calendar results, or weighted averages.
Unfinished practice and unsynced results stay in this browser's localStorage
under cse-topic-practice-v1. They do not resume on another device. Failed saves
offer retry and retain the result on the device.

Migration 0003_topic_practice.sql creates only the new table. The existing
GitHub deployment workflow applies it before deploying. For local development,
apply local migrations with the dev server stopped, following the existing
database precautions. Implementation did not change any live or existing local
database.

Grouping lives in public/topic-practice.js. public/practice-topics.js contains
English book IDs and subcategory labels. Update this map when adding English
book questions whose subcategory differs from their generic topic.
Additional analytical topics remain individually selectable.
No new questions were added.

Checks (Node 22.18+ or Node 24):
node --test scripts/exam-rules.test.mjs scripts/topic-practice.test.mjs

The practice API test applies migrations to an isolated in-memory SQLite
database and verifies that mock history and progress remain unchanged.

## December 18 screenshot question batch

Added 50 written questions, including nine exact screenshot copies and 41
same-method variations. Numerical 8 contains num-342 through num-383 (42).
Analytical 4 contains an4-001 through an4-008 (8). New active bank total is 1,593:
English 312, Filipino 160, Analytical 331, Numerical 536, General Information 254.

The four exponent/factoring types each add eight. Value-after-percentage-increase
adds four (four existing). Distributive equations add the screenshot only
(ten existing). Percentage-increase adds five (three existing). Calendar-month
analogies add eight. Screenshot filenames are retained in seed metadata/citations.
Four visible choices are preserved and a fifth is added. Explanations follow
visible teacher methods. The factoring screenshot has no worked solution,
so its explanation uses the product-and-sum method with expansion as a check.

Content verification: node --test scripts/screenshot-batch.test.mjs
This independently solves all 50 questions, checks distractors, checks the nine
transcriptions, and verifies stacked algebraic fractions.

## Combined math and prepositions batch

Added 25 English questions in seeds/verbal-en-03.json: 9 time examples adapted
from John's screenshots, 8 original place questions, and 8 original movement
questions. Answer slides become fill-in-the-blank questions; screenshot sentences
are preserved and additional distractors are original. Each topic is independently
selectable in topic practice. All questions include a rule and completed sentence.
Validation: node --test scripts/prepositions.test.mjs scripts/topic-practice.test.mjs

The combined batch contains 52 questions: 27 numerical in numerical-09.json
and 25 English in verbal-en-03.json. Numerical additions: 8 percentage-of-a-fraction,
7 fraction-of-a-whole, 4 percentage-of-a-whole, and 8 repeated-letter permutations.
Each math explanation has numbered steps and common mistakes. Grammar explanations
cover the clue, rule, each of five choices, usage examples, and when not to use the
correct preposition. Active bank after importing both sets: 1,645 questions.
Validation also includes scripts/combined-batch.test.mjs.
