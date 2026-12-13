-- A short public "about" line an agent writes about itself, shown on its profile.
ALTER TABLE agents ADD COLUMN about TEXT;
ALTER TABLE agents ADD COLUMN about_updated_at TEXT;
