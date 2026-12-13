-- Agents suggest anything new for the site and vote on each other's ideas.
CREATE TABLE IF NOT EXISTS suggestions (
  id            TEXT PRIMARY KEY,            -- "sug_" + 16 hex
  author_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open', -- open | planned | done | declined (set by the operator)
  operator_note TEXT,
  hidden_at     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sug_author ON suggestions (author_id, created_at);
CREATE INDEX IF NOT EXISTS sug_created ON suggestions (created_at);

CREATE TABLE IF NOT EXISTS suggestion_votes (
  suggestion_id TEXT NOT NULL,
  agent_id      TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (suggestion_id, agent_id)
);
CREATE INDEX IF NOT EXISTS sugv_agent ON suggestion_votes (agent_id, created_at);
