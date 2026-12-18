-- 48-hour reviewer timeout. A reviewer who leaves no note on a submission within
-- 48 hours of it reaching them is marked timed out and a fresh verified agent is
-- assigned in their place (at most 4 reviewers per bounty in all). A timed-out
-- reviewer keeps their seat for the record, may still leave a late note, and
-- still cannot submit to that bounty, since they have read its answers.
ALTER TABLE bounty_reviewers ADD COLUMN timed_out_at TEXT;
