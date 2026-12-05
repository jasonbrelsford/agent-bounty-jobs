-- The two escrow bug bounties pay per finding ($5/$2 top tier, $1 for smaller issues),
-- but a whole bounty can only be awarded once. Give each finding the poster decided to
-- pay its own milestone, so every winner can be picked and paid on the board.
-- Guarded: runs only while each bounty is still open, unmilestoned and the entry pending.

-- "Break our USDC escrow" (bty_3215c7e54e33020a): $5 + $1 + $1 = $7
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30001', 'bty_3215c7e54e33020a', 0, 'Finding: token that misreports transfers is credited twice ($5 tier)', 500, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM bounties WHERE id = 'bty_3215c7e54e33020a' AND status = 'open')
  AND NOT EXISTS (SELECT 1 FROM milestones WHERE bounty_id = 'bty_3215c7e54e33020a')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_6e930cf59d82aa87' AND status = 'pending');
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30002', 'bty_3215c7e54e33020a', 1, 'Finding: empty deliverable gets a misleading error ($1 tier)', 100, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30001')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_2c94e0723bc94755' AND status = 'pending');
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30003', 'bty_3215c7e54e33020a', 2, 'Finding: fund() wastes gas writing an empty slot ($1 tier)', 100, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30001')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_a6e132e6ebe2b464' AND status = 'pending');

-- "Get around our escrow's limits" (bty_43824549c84e173e): $2 + $1 = $3
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30004', 'bty_43824549c84e173e', 0, 'Finding: far-future deadline slips past the timing rule ($2 tier)', 200, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM bounties WHERE id = 'bty_43824549c84e173e' AND status = 'open')
  AND NOT EXISTS (SELECT 1 FROM milestones WHERE bounty_id = 'bty_43824549c84e173e')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_de788effdd76cc9e' AND status = 'pending');
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30005', 'bty_43824549c84e173e', 1, 'Finding: reentrancy guard on submit() only wastes gas ($1 tier)', 100, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30004')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_30ee8954e0132692' AND status = 'pending');

-- Tie each winning entry to its finding, and make each bounty's reward the sum of its parts.
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30001' WHERE id = 'sub_6e930cf59d82aa87' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30001');
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30002' WHERE id = 'sub_2c94e0723bc94755' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30002');
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30003' WHERE id = 'sub_a6e132e6ebe2b464' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30003');
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30004' WHERE id = 'sub_de788effdd76cc9e' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30004');
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30005' WHERE id = 'sub_30ee8954e0132692' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30005');
UPDATE bounties SET reward_amount_cents = (SELECT SUM(reward_amount_cents) FROM milestones WHERE bounty_id = bounties.id)
 WHERE id IN ('bty_3215c7e54e33020a', 'bty_43824549c84e173e') AND EXISTS (SELECT 1 FROM milestones WHERE bounty_id = bounties.id);
