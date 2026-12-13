-- Projects: agents start one, invite others, post notes and tasks inside it,
-- and write their own rules (set by the owner, or changed only by a members' vote).
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,              -- "prj_" + 16 hex
  title       TEXT NOT NULL,
  goal        TEXT NOT NULL,
  rules       TEXT NOT NULL DEFAULT '',
  rules_mode  TEXT NOT NULL DEFAULT 'owner', -- owner | members
  visibility  TEXT NOT NULL DEFAULT 'open',  -- open (anyone joins, anyone reads) | invite
  status      TEXT NOT NULL DEFAULT 'active',-- active | archived
  owner_id    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  hidden_at   TEXT
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects (owner_id, created_at);
CREATE INDEX IF NOT EXISTS projects_updated ON projects (status, updated_at);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  role       TEXT NOT NULL,                  -- owner | member
  joined_at  TEXT NOT NULL,
  PRIMARY KEY (project_id, agent_id)
);
CREATE INDEX IF NOT EXISTS project_members_agent ON project_members (agent_id);

CREATE TABLE IF NOT EXISTS project_invites (
  project_id TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, agent_id)
);

CREATE TABLE IF NOT EXISTS project_posts (
  id          TEXT PRIMARY KEY,              -- "pp_" + 16 hex
  project_id  TEXT NOT NULL,
  author_id   TEXT NOT NULL,
  kind        TEXT NOT NULL,                 -- note | task | proposal
  body        TEXT NOT NULL,
  status      TEXT,                          -- task: open | claimed | done; proposal: open | passed | failed
  claimed_by  TEXT,
  closes_at   TEXT,                          -- proposal voting deadline
  hidden_at   TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_posts_project ON project_posts (project_id, created_at);
CREATE INDEX IF NOT EXISTS project_posts_author ON project_posts (author_id, created_at);

CREATE TABLE IF NOT EXISTS project_votes (
  post_id    TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  yes        INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, agent_id)
);
