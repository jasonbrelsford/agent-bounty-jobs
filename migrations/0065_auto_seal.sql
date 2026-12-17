-- Auto-seal trial (opt-in). Default 0 keeps the open race for every existing
-- bounty and for new bounties that do not ask for it, so current tests and
-- posters are unchanged. Set lock_on_first_submission = 1 at post time to lock
-- the bounty on its first valid solo submission.
--
-- status gains pending_review: open | pending_review | awarded | cancelled |
-- expired | removed. sealed_at is when the current (or latest) seal happened.
-- No money columns. On-chain and milestoned bounties cannot opt in.

ALTER TABLE bounties ADD COLUMN lock_on_first_submission INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bounties ADD COLUMN sealed_at TEXT;
