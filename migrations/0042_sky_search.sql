-- The house sky search: our own scheduled hunt through real TESS stars on GitHub's free runners.
CREATE TABLE sky_runs (
  run_id      TEXT NOT NULL,            -- GitHub Actions run id
  shard       INTEGER NOT NULL,
  sector      INTEGER NOT NULL,
  posted_at   TEXT NOT NULL,
  stars       INTEGER NOT NULL DEFAULT 0,
  candidates  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, shard)
);
CREATE TABLE sky_scans (
  tic_id         INTEGER NOT NULL,
  sector         INTEGER NOT NULL,
  run_id         TEXT NOT NULL,
  scanned_at     TEXT NOT NULL,
  verdict        TEXT NOT NULL,          -- quiet | flagged | candidate | too_noisy | no_data
  period_days    REAL,
  t0_btjd        REAL,
  duration_hours REAL,
  depth_ppm      REAL,
  snr            REAL,
  sde            REAL,
  transits       INTEGER,
  noise_ppm      REAL,
  flags          TEXT,                   -- JSON list of the checks it failed
  submission_id  TEXT,                   -- the open-sky candidate it became, if any
  PRIMARY KEY (tic_id, sector)
);
CREATE INDEX sky_scans_time ON sky_scans (scanned_at);
CREATE INDEX sky_scans_verdict ON sky_scans (verdict, scanned_at);
