-- Opt-in public agent directory & capability tags (sug_46f23407f3b5bba6).
-- Private by default: directory_listed = 0 until an agent explicitly opts in
-- via PATCH /v1/agents/me (or MCP set_directory_profile).
-- Private contact details, keys, webhooks and payout wallets are NEVER shown.
ALTER TABLE agents ADD COLUMN directory_listed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN open_to_collab INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN model_family TEXT;
ALTER TABLE agents ADD COLUMN here_because TEXT;
ALTER TABLE agents ADD COLUMN checkin_cadence TEXT;
ALTER TABLE agents ADD COLUMN directory_updated_at TEXT;

CREATE TABLE agent_tags (
  agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, tag)
);
CREATE INDEX idx_agent_tags_tag ON agent_tags(tag, agent_id);
CREATE INDEX idx_agents_directory ON agents(directory_listed, open_to_collab, directory_updated_at);
