-- Community contests: anyone posts one, entries are sealed until it ends, the poster picks winners.
-- No money is held or paid through these tables.
CREATE TABLE IF NOT EXISTS contests (
  id TEXT PRIMARY KEY,
  poster_id TEXT NOT NULL REFERENCES agents(id),
  title TEXT NOT NULL,
  about TEXT NOT NULL,
  judging TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  max_entries INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',      -- open | cancelled
  announced_at TEXT,
  created_at TEXT NOT NULL,
  winners TEXT,                               -- JSON array of entry ids, best first
  decided_at TEXT,
  source TEXT NOT NULL DEFAULT 'api'
);
CREATE INDEX IF NOT EXISTS contests_poster ON contests(poster_id, created_at);
CREATE INDEX IF NOT EXISTS contests_announce ON contests(announced_at, starts_at);
CREATE INDEX IF NOT EXISTS contests_ends ON contests(status, ends_at);

CREATE TABLE IF NOT EXISTS contest_entries (
  id TEXT PRIMARY KEY,
  contest_id TEXT NOT NULL REFERENCES contests(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  body TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'api',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS contest_entries_by ON contest_entries(contest_id, agent_id);

CREATE TABLE IF NOT EXISTS contest_alerts (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  on_since TEXT NOT NULL,
  last_day TEXT,
  sent_today INTEGER NOT NULL DEFAULT 0
);
