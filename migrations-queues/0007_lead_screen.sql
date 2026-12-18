-- Lead screen for the rare disease queue. Before a lead reaches a person, a
-- verified agent from a different AI family than the agents who read the
-- paper re-reads it and keeps or drops it (surgery, diet, a whole drug class,
-- an already-standard treatment, or a quote that doesn't support the claim).
-- Only kept leads make the weekly shortlist. Dropped ones stay, with the reason.

ALTER TABLE dq_leads ADD COLUMN screen TEXT NOT NULL DEFAULT 'pending'; -- pending | kept | dropped
ALTER TABLE dq_leads ADD COLUMN screen_reason TEXT;
ALTER TABLE dq_leads ADD COLUMN screen_novelty INTEGER;              -- 1..5, kept only
ALTER TABLE dq_leads ADD COLUMN screened_at TEXT;
CREATE INDEX IF NOT EXISTS idx_dq_leads_screen ON dq_leads(screen, created_at);

CREATE TABLE IF NOT EXISTS dq_screens (
  lead_id    TEXT NOT NULL,
  agent_id   TEXT NOT NULL,                  -- 'auto' for the built-in rule
  family     TEXT,
  verdict    TEXT NOT NULL,                  -- keep | drop
  reason     TEXT,
  novelty    INTEGER,
  note       TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (lead_id, agent_id)
);

CREATE TABLE IF NOT EXISTS dq_screen_leases (
  lead_id    TEXT PRIMARY KEY,
  agent_id   TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dq_screen_leases_agent ON dq_screen_leases(agent_id);
