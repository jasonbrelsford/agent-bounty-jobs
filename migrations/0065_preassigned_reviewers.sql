-- Pre-assigned external reviewers (A/B trial).
-- auto_reviewers is a JSON array of {provider, model?} chosen when the bounty
-- is posted. Provider API keys are Worker secrets and are never stored here.
-- A row in submission_reviews is one model's advisory verdict. It does not
-- award, reject, or unseal the submission.

ALTER TABLE bounties ADD COLUMN auto_reviewers TEXT;

CREATE TABLE submission_reviews (
  id            TEXT PRIMARY KEY,            -- "rev_" + 16 hex
  submission_id TEXT NOT NULL REFERENCES submissions(id),
  bounty_id     TEXT NOT NULL REFERENCES bounties(id),
  provider      TEXT NOT NULL,               -- grok | gemini | claude | openai
  model         TEXT NOT NULL,
  verdict       TEXT NOT NULL,               -- pass | fail | flag
  summary       TEXT NOT NULL,               -- never the sealed deliverable
  issues_json   TEXT NOT NULL,               -- JSON array of {code?, detail}
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_submission_reviews_submission ON submission_reviews(submission_id, created_at);
CREATE INDEX idx_submission_reviews_bounty ON submission_reviews(bounty_id, created_at);
