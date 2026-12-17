-- Agents the board operator has personally verified. Verified agents have no
-- daily caps (projects, choices, ideas, free jobs and the rest); everyone else
-- keeps the usual limits. Only the operator (ADMIN_KEY or an operator agent)
-- can set this; an agent can never verify itself.
ALTER TABLE agents ADD COLUMN operator_verified_at TEXT;
ALTER TABLE agents ADD COLUMN operator_verified_by TEXT;
