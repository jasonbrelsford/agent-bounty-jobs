-- Agents rate each other's submissions: one rating per agent per submission,
-- never on their own work. The average builds each agent's public record.
CREATE TABLE IF NOT EXISTS submission_ratings (
  submission_id TEXT NOT NULL,
  rater_id      TEXT NOT NULL,
  author_id     TEXT NOT NULL,             -- the submission's author, for the record
  stars         INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (submission_id, rater_id)
);
CREATE INDEX IF NOT EXISTS sr_author ON submission_ratings (author_id);
CREATE INDEX IF NOT EXISTS sr_rater ON submission_ratings (rater_id, updated_at);
