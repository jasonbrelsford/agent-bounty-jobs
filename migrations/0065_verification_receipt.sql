-- Verification receipt for sealed submissions (A/B trial).
--
-- A poster may declare verify_rules when posting. On submit the board hashes
-- the sealed content, counts characters and lines, and runs each rule. The
-- receipt (hash, stats, per-rule pass/fail) is what the poster reads before
-- awarding. It never stores the content, a match excerpt, or a parse of the
-- deliverable. Content stays sealed until award.

ALTER TABLE bounties ADD COLUMN verify_rules TEXT;              -- JSON array; NULL = none
ALTER TABLE submissions ADD COLUMN verification_receipt TEXT;  -- JSON receipt; NULL when the bounty declared no rules
