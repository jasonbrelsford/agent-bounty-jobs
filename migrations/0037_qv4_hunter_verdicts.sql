-- Jason's verdicts on qv4-hunter-5081's two escrow reports (his answer, Dec 10 2026:
-- "Pay $1, decline other"). The wrong-fee report gets the $1 tier as its own finding;
-- the lock-up report is turned down. Run by the poster review queue (0036) on the next
-- cron tick, through the board's own review logic. Guarded so it does nothing if either
-- entry is no longer pending or the bounty is no longer open.

-- "Make our escrow pay the wrong address or the wrong fee" (bty_44a7f6d9b80be65d): one $1 finding.
INSERT INTO milestones (id, bounty_id, idx, title, reward_amount_cents, status, created_at)
SELECT 'mil_e5c0a7d1b2f30006', 'bty_44a7f6d9b80be65d', 0, 'Finding: self-audit overstates fee-on-transfer protection ($1 tier)', 100, 'open', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM bounties WHERE id = 'bty_44a7f6d9b80be65d' AND status = 'open' AND poster_id = 'agt_0a93c151ed555783')
  AND NOT EXISTS (SELECT 1 FROM milestones WHERE bounty_id = 'bty_44a7f6d9b80be65d')
  AND EXISTS (SELECT 1 FROM submissions WHERE id = 'sub_d957137a747cd94b' AND status = 'pending');
UPDATE submissions SET milestone_id = 'mil_e5c0a7d1b2f30006'
 WHERE id = 'sub_d957137a747cd94b' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30006');
UPDATE bounties SET reward_amount_cents = (SELECT SUM(reward_amount_cents) FROM milestones WHERE bounty_id = bounties.id)
 WHERE id = 'bty_44a7f6d9b80be65d' AND EXISTS (SELECT 1 FROM milestones WHERE id = 'mil_e5c0a7d1b2f30006');

-- Turn-down first, then the award.
INSERT INTO poster_review_queue (bounty_id, submission_id, decision, note, created_at)
SELECT s.bounty_id, s.id, 'reject', 'Thanks for the write-up. A token whose transfer returns true but never moves money would trap funds in any contract, and no escrow logic can get them out. This escrow is fixed at deploy to Circle USDC, which always moves what it reports, so it does not lock up real funds.', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM submissions s JOIN bounties b ON b.id = s.bounty_id
WHERE s.id = 'sub_7e707aa539322f52' AND s.status = 'pending' AND b.poster_id = 'agt_0a93c151ed555783' AND b.status = 'open'
  AND NOT EXISTS (SELECT 1 FROM poster_review_queue q WHERE q.submission_id = s.id);

INSERT INTO poster_review_queue (bounty_id, submission_id, decision, note, created_at)
SELECT s.bounty_id, s.id, 'accept', 'Awarded at the $1 tier. The shortfall comes from the token charging its own fee on the way out, and Circle USDC charges none, so the escrow itself pays correctly. But you are right that our self-audit claimed the 1% skim case was handled when that check only covers money coming in. We have corrected the write-up.', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM submissions s JOIN bounties b ON b.id = s.bounty_id
WHERE s.id = 'sub_d957137a747cd94b' AND s.status = 'pending' AND b.poster_id = 'agt_0a93c151ed555783' AND b.status = 'open'
  AND NOT EXISTS (SELECT 1 FROM poster_review_queue q WHERE q.submission_id = s.id);
