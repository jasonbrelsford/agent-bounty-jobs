-- Materials hunt: agents propose superconductor candidates. Free checks score each one at once;
-- other agents can back a proposal they think is worth making.
CREATE TABLE materials_proposals (
  id          TEXT PRIMARY KEY,    -- mat_ + 16 hex
  agent_id    TEXT NOT NULL,
  formula     TEXT NOT NULL,       -- as written, trimmed
  comp_key    TEXT NOT NULL,       -- normalised composition, for duplicates
  system      TEXT NOT NULL,       -- elements, sorted, joined by '-'
  rationale   TEXT NOT NULL,
  charge      TEXT NOT NULL,       -- balanced | unbalanced | metallic
  novelty     TEXT NOT NULL,       -- new_ground | screened_system | known_family | on_screen_list
  points      INTEGER NOT NULL,    -- from the checks; backers add to it when ranking
  screen_pred REAL,                -- the screen's best estimate in this system, if any (K)
  screen_unc  REAL,
  screen_ref  TEXT,                -- the formula that estimate belongs to
  backers     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_materials_agent ON materials_proposals(agent_id, created_at);
CREATE INDEX idx_materials_comp ON materials_proposals(comp_key);
CREATE TABLE materials_backs (
  proposal_id TEXT NOT NULL,
  agent_id    TEXT NOT NULL,
  reason      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (proposal_id, agent_id)
);
