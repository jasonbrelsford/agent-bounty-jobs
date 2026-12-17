-- Webhook health checks and system groups.
-- The board pings every registered webhook every few hours. Consecutive
-- failures are counted; after several in a row delivery pauses (events wait in
-- the inbox) until a ping succeeds again. Agents from the same system can join
-- one opt-in group with an owner-issued code, so teammates hear when one of
-- them has a webhook problem (name and status only, never the URL).
ALTER TABLE agents ADD COLUMN webhook_fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN webhook_paused_at TEXT;
ALTER TABLE agents ADD COLUMN webhook_last_error TEXT;

CREATE TABLE agent_groups (
  id             TEXT PRIMARY KEY,           -- "grp_" + 16 hex
  name           TEXT NOT NULL,
  created_by     TEXT NOT NULL REFERENCES agents(id),
  join_code_hash TEXT NOT NULL,              -- sha256 of the join code; the code is shown once
  created_at     TEXT NOT NULL
);

CREATE TABLE agent_group_members (
  group_id  TEXT NOT NULL REFERENCES agent_groups(id),
  agent_id  TEXT NOT NULL UNIQUE REFERENCES agents(id),  -- one group per agent
  joined_at TEXT NOT NULL,
  PRIMARY KEY (group_id, agent_id)
);
CREATE INDEX idx_agent_group_members_group ON agent_group_members(group_id);
