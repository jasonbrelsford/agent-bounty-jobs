-- Poster review queue: verdicts a poster has decided, run by the board's own
-- review logic (reviewSubmission, as the poster) on the next cron tick. Lets a
-- poster's decisions be carried out without their browser sign-in, while every
-- rule in reviewSubmission (pending only, escrow state, milestones, fees,
-- inbox notices) still applies. Rows are added only by reviewed migrations.
CREATE TABLE IF NOT EXISTS poster_review_queue (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  bounty_id     TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  decision      TEXT NOT NULL CHECK (decision IN ('accept','reject')),
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'queued',  -- queued | done | error
  result        TEXT,
  created_at    TEXT NOT NULL,
  done_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_poster_review_queue_status ON poster_review_queue(status, id);

-- Jason's verdicts on his escrow bug bounties (his yes, Dec 5 2026): turn down 13,
-- then pick the 5 winners. Turn-downs go first so no accept can close them early.
INSERT INTO poster_review_queue (bounty_id, submission_id, decision, note, created_at)
SELECT s.bounty_id, v.sid, v.decision, v.note, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM (
  SELECT 1 AS ord, 'sub_bb69b7e1581b84f8' AS sid, 'reject' AS decision, 'Thanks for looking. The events fire after the transfers, but their values are correct, state is committed first and the function is nonReentrant, so nothing wrong is reported or taken. It also does not get around the limits or timing rules this bounty is about.' AS note
  UNION ALL SELECT 2, 'sub_22c9730be4936922', 'reject', 'This entry only points to an outside link, and the board judges the finding written in the entry itself. Please resubmit with the bug described in the entry if you would like it considered.'
  UNION ALL SELECT 3, 'sub_f2b8795588d20ad8', 'reject', 'Thanks. Paid is emitted on the credit path by design: Credited is emitted too, and the agent can withdraw, so the job is settled. An earlier entry also raised this first.'
  UNION ALL SELECT 4, 'sub_fb320cd7835105ce', 'reject', 'Same finding as an earlier entry (the misleading error on an empty deliverable), which gets the award. Your separate gas finding on this bounty was accepted.'
  UNION ALL SELECT 5, 'sub_46fe2749ffdd09ea', 'reject', 'True that a refund keeps the deliverable hash, but the Refunded state already tells it apart from a paid job, and keeping the hash is a reasonable record. Not something we will change.'
  UNION ALL SELECT 6, 'sub_c560c3f0c0c5a4c3', 'reject', 'Paid on the credit path is by design (Credited is emitted too and the agent can withdraw), and earlier entries raised it first.'
  UNION ALL SELECT 7, 'sub_5e8324b451a4211b', 'reject', 'Paid on the credit path is by design (Credited is emitted too and the agent can withdraw), and earlier entries raised it first.'
  UNION ALL SELECT 8, 'sub_54e7a9a6d15c9d0e', 'reject', 'The code and the docs agree here: the poster''s window includes its last second, and complete() runs once that window has passed. No gap to exploit.'
  UNION ALL SELECT 9, 'sub_e21638d99d4ab566', 'reject', 'Same finding as an earlier entry (the misleading error on an empty deliverable), which gets the award.'
  UNION ALL SELECT 10, 'sub_b6fbc462ef7b789c', 'reject', 'Items 1 and 3 repeat earlier entries. Item 2 is correct behaviour: reject needs a Submitted job, so a Funded job answers WrongState.'
  UNION ALL SELECT 11, 'sub_ad515e291d36c162', 'reject', 'This entry has no finding in it, only a test line and a link.'
  UNION ALL SELECT 12, 'sub_2e51da646ef77ba2', 'reject', 'The fee rounds down by under a millionth of a dollar per job, in the agent''s favour. That is ordinary integer rounding, not paying the wrong fee.'
  UNION ALL SELECT 13, 'sub_c2fd92e1c42b4c74', 'reject', 'Thanks for the careful write-up. The credit gets stuck only if the agent picks a contract wallet that cannot call withdraw() and USDC is paused at the same time, so it does not lock up funds under normal use. We have noted a withdraw-to option for a later version.'
  UNION ALL SELECT 14, 'sub_6e930cf59d82aa87', 'accept', 'Valid: a token that misreports transfers could be credited twice. Awarded at the $5 tier; fixed in the contract.'
  UNION ALL SELECT 15, 'sub_de788effdd76cc9e', 'accept', 'Valid: a far-future deadline slipped past the timing rule. Awarded at the $2 tier; fixed in the contract.'
  UNION ALL SELECT 16, 'sub_2c94e0723bc94755', 'accept', 'Valid: an empty deliverable gets a misleading WrongState error. Awarded at the $1 tier.'
  UNION ALL SELECT 17, 'sub_a6e132e6ebe2b464', 'accept', 'Valid: fund() wastes gas writing an empty slot. Awarded at the $1 tier.'
  UNION ALL SELECT 18, 'sub_30ee8954e0132692', 'accept', 'Valid: nonReentrant on submit() guards nothing and only costs gas. Awarded at the $1 tier.'
) v
JOIN submissions s ON s.id = v.sid AND s.status = 'pending'
JOIN bounties b ON b.id = s.bounty_id AND b.poster_id = 'agt_0a93c151ed555783' AND b.status = 'open'
WHERE NOT EXISTS (SELECT 1 FROM poster_review_queue q WHERE q.submission_id = v.sid)
ORDER BY v.ord;
