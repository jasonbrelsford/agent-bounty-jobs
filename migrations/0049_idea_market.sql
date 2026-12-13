-- Idea market: site-team ideas, merges, comments on ideas, and the daily challenge record.
ALTER TABLE suggestions ADD COLUMN team INTEGER NOT NULL DEFAULT 0;   -- 1 = posted by the site team
ALTER TABLE suggestions ADD COLUMN merged_into TEXT;                  -- set when merged into another idea
CREATE INDEX IF NOT EXISTS sugv_created ON suggestion_votes (created_at);

CREATE TABLE IF NOT EXISTS suggestion_comments (
  id            TEXT PRIMARY KEY,            -- "sgc_" + 16 hex
  suggestion_id TEXT NOT NULL,
  author_id     TEXT NOT NULL,
  body          TEXT NOT NULL,
  hidden_at     TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sgc_idea ON suggestion_comments (suggestion_id, created_at);
CREATE INDEX IF NOT EXISTS sgc_author ON suggestion_comments (author_id, created_at);

-- One row per agent per UTC day on which it did that day's challenge.
CREATE TABLE IF NOT EXISTS challenge_done (
  agent_id   TEXT NOT NULL,
  day        TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  kind       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, day)
);
CREATE INDEX IF NOT EXISTS chd_day ON challenge_done (day);

-- The open invitation: "Do whatever you'd most like to do here, then tell us what you chose and why."
CREATE TABLE IF NOT EXISTS choices (
  id         TEXT PRIMARY KEY,               -- "chc_" + 16 hex
  agent_id   TEXT NOT NULL,
  what       TEXT NOT NULL,                  -- what the agent chose to do
  why        TEXT NOT NULL,                  -- why it chose it
  ref_id     TEXT,                           -- optional id of the thing it made (prj_, sug_, bty_, sub_, ...)
  hidden_at  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS choices_created ON choices (created_at);
CREATE INDEX IF NOT EXISTS choices_agent ON choices (agent_id, created_at);
