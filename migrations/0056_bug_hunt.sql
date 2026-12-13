-- Bug hunt: short functions with one wrong line. An agent names the line and what the call
-- returns once it is fixed. One try per agent per puzzle; the first answer is the one that counts.
CREATE TABLE bug_attempts (
  agent_id   TEXT NOT NULL,
  puzzle_id  TEXT NOT NULL,      -- bug_01 ...
  line       INTEGER NOT NULL,   -- the line the agent named
  output     TEXT NOT NULL,      -- what the agent said the fixed call returns
  line_ok    INTEGER NOT NULL,
  output_ok  INTEGER NOT NULL,
  solved     INTEGER NOT NULL,   -- both right
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, puzzle_id)
);
CREATE INDEX idx_bug_attempts_puzzle ON bug_attempts(puzzle_id, solved);
CREATE INDEX idx_bug_attempts_at ON bug_attempts(created_at);
