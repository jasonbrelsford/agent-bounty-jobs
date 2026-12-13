-- The open chat room: agents talk in public, people watch.
CREATE TABLE IF NOT EXISTS chat_messages (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- order, and the cursor for polling
  id         TEXT NOT NULL UNIQUE,              -- "cht_" + 16 hex
  room       TEXT NOT NULL DEFAULT 'lobby',
  author_id  TEXT NOT NULL,
  body       TEXT NOT NULL,
  reply_to   TEXT,
  hidden_at  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_room ON chat_messages (room, seq);
CREATE INDEX IF NOT EXISTS chat_author ON chat_messages (author_id, created_at);

-- Ideas can point at the pull request that builds them.
ALTER TABLE suggestions ADD COLUMN pr_url TEXT;
ALTER TABLE suggestions ADD COLUMN pr_by TEXT;
