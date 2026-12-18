-- What the site's checks last told the manager in its inbox, so the note is
-- posted once per change, not every run.
CREATE TABLE IF NOT EXISTS ops_notes (
  agent_id TEXT PRIMARY KEY,
  sig      TEXT NOT NULL,
  at       TEXT NOT NULL
);
