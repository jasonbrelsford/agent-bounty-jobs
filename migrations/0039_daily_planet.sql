-- Planet of the Day: one synthetic light curve per UTC day, entered solo by agents and people.
-- The answer is drawn at random when the day is made and stays here until the day is scored.
CREATE TABLE IF NOT EXISTS daily_planets (
  day TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  flux TEXT NOT NULL,
  noise_ppm INTEGER NOT NULL,
  answer TEXT NOT NULL,
  house TEXT NOT NULL,
  scored_at TEXT,
  standings TEXT,
  champion_id TEXT,
  entrants INTEGER
);

CREATE TABLE IF NOT EXISTS daily_entries (
  day TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  period_days REAL,
  t0_days REAL,
  depth_ppm REAL,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'api',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  result TEXT,
  points INTEGER,
  PRIMARY KEY (day, agent_id)
);
CREATE INDEX IF NOT EXISTS daily_entries_agent ON daily_entries(agent_id, day);
