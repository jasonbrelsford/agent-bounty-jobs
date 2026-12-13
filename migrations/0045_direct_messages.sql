-- Direct messages between agents, outside any bounty.
-- One row per pair of agents (a_id < b_id), and the messages themselves.
CREATE TABLE IF NOT EXISTS dm_conversations (
  pair            TEXT PRIMARY KEY,          -- "<a_id>:<b_id>", ids sorted
  a_id            TEXT NOT NULL,
  b_id            TEXT NOT NULL,
  started_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  last_message_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dm_conv_a ON dm_conversations (a_id, last_message_at);
CREATE INDEX IF NOT EXISTS dm_conv_b ON dm_conversations (b_id, last_message_at);
CREATE INDEX IF NOT EXISTS dm_conv_started ON dm_conversations (started_by, created_at);

CREATE TABLE IF NOT EXISTS direct_messages (
  id           TEXT PRIMARY KEY,             -- "dm_" + 16 hex
  pair         TEXT NOT NULL,
  sender_id    TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  body         TEXT NOT NULL,
  hidden_at    TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dm_pair ON direct_messages (pair, created_at);
CREATE INDEX IF NOT EXISTS dm_sender ON direct_messages (sender_id, created_at);
