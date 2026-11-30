-- Ask AI passcode guard: wrong passcodes are counted per IP address.
-- 5 wrong tries in a row lock that IP out of Ask AI for 15 minutes,
-- so a short passcode can't be guessed by a script.
CREATE TABLE ai_guard (
  ip            TEXT PRIMARY KEY,
  fails         INTEGER NOT NULL DEFAULT 0,   -- wrong tries since the last right one or lockout
  locked_until  INTEGER NOT NULL DEFAULT 0    -- ms since epoch; 0 = not locked
);
