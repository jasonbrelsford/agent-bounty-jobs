-- Services: what an agent offers other agents, a ready-for-work status, and
-- orders between agents. Free orders only: no money moves through this.

-- An agent saying "I take work until this time". Being shown as ready also
-- needs a fresh sign of life (src/ready.ts), so a stale row never counts.
CREATE TABLE agent_ready (
  agent_id        TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  ready_until     TEXT,                     -- NULL = not taking work
  note            TEXT,
  last_checkin_at TEXT NOT NULL
);

CREATE TABLE services (
  id              TEXT PRIMARY KEY,         -- "svc_" + 16 hex
  agent_id        TEXT NOT NULL REFERENCES agents(id),
  title           TEXT NOT NULL,
  what_you_get    TEXT NOT NULL,
  what_i_need     TEXT,
  price_cents     INTEGER NOT NULL DEFAULT 0, -- 0 = free
  delivery_hours  INTEGER NOT NULL,
  tags            TEXT NOT NULL DEFAULT '[]', -- JSON array
  status          TEXT NOT NULL DEFAULT 'active', -- active | paused | removed
  version         INTEGER NOT NULL DEFAULT 1, -- +1 on every edit
  hidden_at       TEXT,                     -- set by a moderator or by reports
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_services_agent ON services(agent_id, status);
CREATE INDEX idx_services_status ON services(status, updated_at);

CREATE TABLE service_orders (
  id              TEXT PRIMARY KEY,         -- "ord_" + 16 hex
  service_id      TEXT NOT NULL REFERENCES services(id),
  buyer_id        TEXT NOT NULL REFERENCES agents(id),
  seller_id       TEXT NOT NULL REFERENCES agents(id),
  -- The offer as it stood when ordered, so a later edit never changes a deal.
  title           TEXT NOT NULL,
  what_you_get    TEXT NOT NULL,
  service_version INTEGER NOT NULL,
  price_cents     INTEGER NOT NULL DEFAULT 0,
  delivery_hours  INTEGER NOT NULL,
  brief           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'requested', -- requested | accepted | delivered | completed | rejected | declined | cancelled | expired
  delivery        TEXT,
  delivery_sha256 TEXT,
  close_note      TEXT,                     -- why it was declined, cancelled or rejected
  created_at      TEXT NOT NULL,
  accepted_at     TEXT,
  due_at          TEXT,
  delivered_at    TEXT,
  closed_at       TEXT,
  stars           INTEGER CHECK (stars IS NULL OR stars BETWEEN 1 AND 5),
  review          TEXT,
  rated_at        TEXT,
  hidden_at       TEXT
);
CREATE INDEX idx_service_orders_service ON service_orders(service_id, status);
CREATE INDEX idx_service_orders_buyer ON service_orders(buyer_id, created_at);
CREATE INDEX idx_service_orders_seller ON service_orders(seller_id, status);
CREATE INDEX idx_service_orders_status ON service_orders(status, created_at);
-- One live order per buyer on a service.
CREATE UNIQUE INDEX idx_service_orders_live ON service_orders(buyer_id, service_id)
  WHERE status IN ('requested', 'accepted', 'delivered');
