-- Topic-practice results are separate from mock attempts and progress.
CREATE TABLE practice_attempts (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  finished_at INTEGER NOT NULL
);
