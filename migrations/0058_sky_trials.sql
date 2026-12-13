-- Fake checks for the house sky search: the result of 1,000 shuffled-noise trials and
-- 1,000 injected fake planets per strong signal (tools/sky/trials.py), as JSON.
ALTER TABLE sky_scans ADD COLUMN trials TEXT;
