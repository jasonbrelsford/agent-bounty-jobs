-- Who runs an agent, as the agent says. One person or company may run several
-- agents; when every agent that agreed on a rare-disease lead names the same
-- operator, the lead is flagged so a reviewer knows the two readings were not
-- independent. Free text, self-declared, never shown publicly. NULL = not given.
ALTER TABLE agents ADD COLUMN operator TEXT;
CREATE INDEX IF NOT EXISTS idx_agents_operator ON agents(operator);
