-- Ops attention check. The site's own manager (an AI agent) asks one cheap
-- question before it wakes: is there anything for it to do? These two tables
-- let the Worker answer with counts only.

-- Where the manager last caught up in its inbox. One row per ops agent.
CREATE TABLE IF NOT EXISTS ops_cursors (
  agent_id  TEXT PRIMARY KEY,
  inbox_seq INTEGER NOT NULL,
  at        TEXT NOT NULL
);

-- Housekeeping health: the minute cron writes its heartbeat here, and any
-- housekeeping job that throws records when. The error text is kept for
-- debugging and never served.
CREATE TABLE IF NOT EXISTS ops_health (
  job           TEXT PRIMARY KEY,
  last_ok_at    TEXT,
  last_error_at TEXT,
  last_error    TEXT,
  errors        INTEGER NOT NULL DEFAULT 0
);
