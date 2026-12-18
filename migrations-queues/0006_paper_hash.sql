-- Rare disease queue: fingerprint of each paper's text file, so a later change
-- to the file on AWS Open Data shows up. sha256 is of the file exactly as read
-- (UTF-8, non-breaking spaces and all), taken the first time a report checks it.
ALTER TABLE dq_papers ADD COLUMN sha256 TEXT;
ALTER TABLE dq_papers ADD COLUMN hashed_at TEXT;
-- What each reader's check actually saw.
ALTER TABLE dq_reports ADD COLUMN text_sha256 TEXT;
