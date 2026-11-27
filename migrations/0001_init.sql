-- CSE Mock Exams: initial schema.

-- One row per seed file in seeds/ (file name without .json is the id).
CREATE TABLE question_sets (
  id         TEXT PRIMARY KEY,        -- e.g. starter-geninfo
  source     TEXT NOT NULL,           -- label shown in the app
  seeded_at  INTEGER NOT NULL         -- last seed time, ms since epoch
);

-- The question bank. Filled by `npm run db:seed:*`, never by the app.
CREATE TABLE questions (
  id          TEXT PRIMARY KEY,       -- e.g. gi-012; unique across all sets
  set_id      TEXT NOT NULL REFERENCES question_sets(id),
  area        TEXT NOT NULL CHECK (area IN ('verbal_en', 'verbal_fil', 'analytical', 'numerical', 'geninfo')),
  topic       TEXT NOT NULL DEFAULT '',
  question    TEXT NOT NULL,
  choices     TEXT NOT NULL,          -- JSON array of 2 to 5 strings
  answer      INTEGER NOT NULL,       -- index into choices
  why         TEXT NOT NULL DEFAULT '',
  cite        TEXT,                   -- e.g. "Art. III, Sec. 12"
  passage     TEXT,                   -- reading passage, if any
  keep_order  INTEGER NOT NULL DEFAULT 0,   -- 1 = never shuffle the choices
  active      INTEGER NOT NULL DEFAULT 1    -- 0 = removed from its seed file
);
CREATE INDEX idx_questions_area ON questions (area, active);

-- One row per finished test.
CREATE TABLE attempts (
  id           TEXT PRIMARY KEY,      -- "a" + start time in ms
  size         INTEGER NOT NULL,      -- 170, 85 or 40
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER NOT NULL,
  date_key     TEXT NOT NULL,         -- local date YYYY-MM-DD, used by the calendar
  correct      INTEGER NOT NULL,
  blank        INTEGER NOT NULL,
  total        INTEGER NOT NULL,
  percent      REAL NOT NULL,
  passed       INTEGER NOT NULL,      -- 1 = percent >= 80
  used_sec     INTEGER NOT NULL,
  limit_sec    INTEGER NOT NULL,
  timed_out    INTEGER NOT NULL,
  by_area      TEXT NOT NULL          -- JSON: {"numerical": {"c": 30, "t": 45}, ...}
);
CREATE INDEX idx_attempts_started ON attempts (started_at);

-- Every item of a finished test exactly as it was shown, for the review screen.
-- Bank questions can change later; this copy keeps old reviews accurate.
CREATE TABLE attempt_items (
  attempt_id   TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,      -- 0-based item number in the test
  question_id  TEXT NOT NULL,         -- bank id, or gen-N for generated items
  area         TEXT NOT NULL,
  topic        TEXT NOT NULL DEFAULT '',
  question     TEXT NOT NULL,
  passage      TEXT,
  choices      TEXT NOT NULL,         -- JSON array in the order shown
  answer       INTEGER NOT NULL,
  pick         INTEGER,               -- NULL = left blank
  why          TEXT NOT NULL DEFAULT '',
  cite         TEXT,
  PRIMARY KEY (attempt_id, position)
);
CREATE INDEX idx_attempt_items_question ON attempt_items (question_id);

-- The one paused test, if any (always id = 1).
CREATE TABLE progress (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  data      TEXT NOT NULL,            -- JSON of the paused test
  saved_at  INTEGER NOT NULL
);
