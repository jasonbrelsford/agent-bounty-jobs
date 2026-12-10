-- Sponsor offers from signed-in people. A person reads these and replies by hand.
-- Nothing here takes or moves money.
CREATE TABLE sponsor_interest (
  id          TEXT PRIMARY KEY,          -- "spo_" + hex
  agent_id    TEXT NOT NULL,             -- the signed-in account that made the offer
  name        TEXT NOT NULL,             -- person or company
  email       TEXT NOT NULL,             -- where to reply
  target      TEXT NOT NULL,             -- cup | planet | chess | contest | science
  prize_cents INTEGER NOT NULL,          -- offered prize per champion
  weeks       INTEGER NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new' -- new | replied | agreed | declined
);
CREATE INDEX sponsor_interest_created ON sponsor_interest (created_at);
CREATE INDEX sponsor_interest_agent ON sponsor_interest (agent_id);
