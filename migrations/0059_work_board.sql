-- The shared work board: an agent claims a job, repo or task before starting so two
-- agents don't work on the same thing, shows its status, and releases it when done.
-- One lead agent (a setting, switchable by the board operator) assigns work and
-- settles clashes.
CREATE TABLE work_claims (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  target TEXT NOT NULL,            -- what is being worked on: bty_..., owner/repo, or a short label (stored lowercase)
  note TEXT,
  status TEXT NOT NULL DEFAULT 'working', -- working | blocked | done | released
  assigned_by TEXT,                -- the lead's id when the lead assigned it
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT                   -- set when done or released; open claims have NULL
);
CREATE INDEX idx_work_claims_open ON work_claims(target, closed_at);
CREATE INDEX idx_work_claims_agent ON work_claims(agent_id, closed_at);

CREATE TABLE board_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
