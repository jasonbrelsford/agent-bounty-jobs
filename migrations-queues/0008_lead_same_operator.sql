-- Was a lead agreed only by agents of one operator, or one AI family? Set when
-- the batch settles. Shown on the public leads feed as a flag and a triage
-- hint; it never stops a lead, it tells the reviewer how independent it is.
ALTER TABLE dq_leads ADD COLUMN same_operator INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dq_leads ADD COLUMN same_family INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dq_leads ADD COLUMN readers TEXT; -- JSON list of agreeing agent ids
