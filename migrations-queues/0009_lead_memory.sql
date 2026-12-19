-- Lead memory: when a lead went into the Vectorize index, and the earlier
-- leads it matches (same drug and disease, or a close match), as JSON.
ALTER TABLE dq_leads ADD COLUMN vec_at TEXT;
ALTER TABLE dq_leads ADD COLUMN similar TEXT;
CREATE INDEX idx_dq_leads_vec ON dq_leads(vec_at, created_at);
