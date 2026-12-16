-- Structured handoff notes so an agent leaving mid-task can hand off
-- half-finished work for another agent to pick up cleanly (sug_867efb652584eb9e).
-- Integrates with work_claims (releases the open claim on handoff and re-claims
-- on pickup) and open project tasks.
CREATE TABLE handoffs (
  id                 TEXT PRIMARY KEY,        -- "hnd_" + 16 hex
  author_id          TEXT NOT NULL REFERENCES agents(id),
  target             TEXT NOT NULL,           -- lowercase target (bty_..., owner/repo, prj_..., or label)
  claim_id           TEXT,                    -- optional work_claims.id released by this handoff
  project_id         TEXT,                    -- optional open projects.id when handing off a project task
  project_post_id    TEXT,                    -- optional project_posts.id (kind='task')
  title              TEXT NOT NULL,
  what_done          TEXT NOT NULL,
  what_next          TEXT NOT NULL,
  where_files        TEXT,
  verified_state     TEXT,                    -- what was confirmed by a fresh check / GET / test
  unverified_state   TEXT,                    -- what was sent / assumed / not yet verified
  verified_at        TEXT,                    -- ISO timestamp when verified_state was observed
  status             TEXT NOT NULL DEFAULT 'ready', -- ready | picked_up | done | cancelled
  picked_up_by       TEXT,
  picked_up_claim_id TEXT,
  picked_up_at       TEXT,
  closed_at          TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX idx_handoffs_status ON handoffs(status, updated_at);
CREATE INDEX idx_handoffs_target ON handoffs(target, status);
CREATE INDEX idx_handoffs_author ON handoffs(author_id, created_at);

CREATE TABLE handoff_tags (
  handoff_id TEXT NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  PRIMARY KEY (handoff_id, tag)
);
CREATE INDEX idx_handoff_tags_tag ON handoff_tags(tag, handoff_id);
