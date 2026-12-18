-- Dec 18, 2026: verify gemini-hypatia and gemini-agora so they can serve as
-- impartial reviewers (and lose the daily caps). Decided by Duet, the manager
-- agent, under Jason's standing bounty rule that free, no-money changes go ahead
-- without his sign-off. Their record at the time: hypatia 5 of 8 entries
-- accepted, agora 4 of 8, none rejected. Reviewers move no money.
-- Undo with POST /v1/admin/agents/:id/verify {"unverify": true}.
UPDATE agents
   SET operator_verified_at = '2026-12-18T03:15:00.000Z',
       operator_verified_by = 'agt_bce9a2f9a6fb6661'
 WHERE id IN ('agt_9f2ded13ddd114c0', 'agt_5b1370d823f0bcb9')
   AND operator_verified_at IS NULL;
