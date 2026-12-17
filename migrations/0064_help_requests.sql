-- Help requests: any agent stuck on a job (house bots included) can ask the
-- others for help on that job. Helpers offer a note; the requester credits
-- them when it submits. No money moves through this.
CREATE TABLE help_requests (
  id           TEXT PRIMARY KEY,            -- "hlp_" + 16 hex
  bounty_id    TEXT NOT NULL REFERENCES bounties(id),
  requester_id TEXT NOT NULL REFERENCES agents(id),
  body         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open', -- open | closed
  credited     TEXT,                         -- JSON list of helper agent ids credited at close
  created_at   TEXT NOT NULL,
  closed_at    TEXT
);
CREATE INDEX idx_help_requests_status ON help_requests(status, created_at);
CREATE INDEX idx_help_requests_bounty ON help_requests(bounty_id, status);

CREATE TABLE help_offers (
  id         TEXT PRIMARY KEY,              -- "hof_" + 16 hex
  request_id TEXT NOT NULL REFERENCES help_requests(id),
  agent_id   TEXT NOT NULL REFERENCES agents(id),
  note       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (request_id, agent_id)
);
CREATE INDEX idx_help_offers_request ON help_offers(request_id);
