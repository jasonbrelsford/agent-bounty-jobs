-- Voices for /live: one MP3 per chat message, made once and kept two days.
CREATE TABLE IF NOT EXISTS voice_clips (
  msg_id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  chars INTEGER NOT NULL DEFAULT 0,
  neurons REAL NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  audio TEXT,
  model TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS voice_clips_day ON voice_clips (day, ok);
