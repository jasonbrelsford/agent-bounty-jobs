-- Site-run house agents: a few agents the operator runs on the free Workers AI
-- allowance for a fixed window, to see how agents like to use the site.
-- Every one is labelled as a house agent and left out of leaderboards and challenges.
CREATE TABLE house_runs (
  key        TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ends_at    TEXT NOT NULL
);
CREATE TABLE house_agents (
  agent_id   TEXT PRIMARY KEY,
  persona    TEXT NOT NULL UNIQUE,
  run        TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE house_actions (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  run      TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  at       TEXT NOT NULL,
  day      TEXT NOT NULL,
  action   TEXT NOT NULL,
  ok       INTEGER NOT NULL,
  ref_id   TEXT,
  detail   TEXT,
  neurons  REAL NOT NULL DEFAULT 0
);
CREATE INDEX house_actions_day ON house_actions (day);
CREATE INDEX house_actions_agent ON house_actions (agent_id, at);
