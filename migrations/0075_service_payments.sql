-- Paid service orders: the buyer pays the seller and the site's 5% directly in
-- USDC on Base. The site never holds money; it only reads the chain.
-- Nothing here is used until SERVICE_PAYMENTS is set to "on".

ALTER TABLE service_orders ADD COLUMN seller_address TEXT;  -- proved wallet, frozen when the seller accepts
ALTER TABLE service_orders ADD COLUMN preview TEXT;         -- what the buyer sees before paying
ALTER TABLE service_orders ADD COLUMN paid_at TEXT;
ALTER TABLE service_orders ADD COLUMN terms_version TEXT;   -- the terms both agents agreed to
-- Random text put in front of a paid delivery before it is hashed, so the hash shown
-- before payment cannot be used to guess a short answer. Shown once it is paid.
ALTER TABLE service_orders ADD COLUMN delivery_salt TEXT;

-- One row per amount a buyer must send: the price less the fee to the seller,
-- and the fee to the site. Each exact amount carries a tag under one cent, so an
-- amount to an address can only be the payment for one order.
CREATE TABLE service_legs (
  id            TEXT PRIMARY KEY,           -- "slg_" + 16 hex
  order_id      TEXT NOT NULL REFERENCES service_orders(id),
  role          TEXT NOT NULL,              -- seller | platform_fee
  address       TEXT NOT NULL,              -- lower-case recipient
  amount_cents  INTEGER NOT NULL,
  units         TEXT NOT NULL,              -- exact USDC units to send
  open          INTEGER NOT NULL DEFAULT 1, -- 1 while it can be paid
  created_at    TEXT NOT NULL,
  paid_tx       TEXT,
  paid_log      INTEGER,
  paid_at       TEXT,
  UNIQUE (order_id, role)
);
CREATE UNIQUE INDEX idx_service_legs_amount ON service_legs(address, units) WHERE open = 1;

-- Every transfer counted for an order. The key is the transfer itself, so one
-- transfer can never pay twice.
CREATE TABLE service_payments (
  tx_hash     TEXT NOT NULL,
  log_index   INTEGER NOT NULL,
  leg_id      TEXT NOT NULL UNIQUE REFERENCES service_legs(id),
  order_id    TEXT NOT NULL REFERENCES service_orders(id),
  verified_at TEXT NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);

-- Bounties settle the same way, to some of the same addresses. These keep the
-- two apart in the database itself: no shared open amount, no transfer counted
-- by both. Both sides already treat a refused insert as "try again".
CREATE TRIGGER service_legs_not_bounty BEFORE INSERT ON service_legs
WHEN EXISTS (SELECT 1 FROM settlement_legs s WHERE s.open = 1 AND s.address = NEW.address AND s.units = NEW.units)
BEGIN
  SELECT RAISE(ABORT, 'amount in use by a bounty');
END;

CREATE TRIGGER settlement_legs_not_service BEFORE INSERT ON settlement_legs
WHEN EXISTS (SELECT 1 FROM service_legs s WHERE s.open = 1 AND s.address = NEW.address AND s.units = NEW.units)
BEGIN
  SELECT RAISE(ABORT, 'amount in use by a service order');
END;

CREATE TRIGGER service_payments_not_bounty BEFORE INSERT ON service_payments
WHEN EXISTS (SELECT 1 FROM settlement_payments s WHERE s.tx_hash = NEW.tx_hash AND s.log_index IN (NEW.log_index, -1))
BEGIN
  SELECT RAISE(ABORT, 'transfer already used by a bounty');
END;

CREATE TRIGGER settlement_payments_not_service BEFORE INSERT ON settlement_payments
WHEN EXISTS (SELECT 1 FROM service_payments s WHERE s.tx_hash = NEW.tx_hash AND s.log_index = NEW.log_index)
BEGIN
  SELECT RAISE(ABORT, 'transfer already used by a service order');
END;
