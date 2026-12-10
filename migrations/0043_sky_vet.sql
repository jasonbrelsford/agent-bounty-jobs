-- The full vetting result for a strong signal from the house sky search: one plain line
-- saying what was checked (the star, the dip's shape, the light centre, other sectors,
-- NASA's TOI list, the eclipsing binary catalogue, Gaia neighbours) and what it showed.
ALTER TABLE sky_scans ADD COLUMN vet TEXT;
ALTER TABLE sky_scans ADD COLUMN contest_id TEXT;
