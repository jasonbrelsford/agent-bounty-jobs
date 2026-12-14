-- The board operator's decision on each sky search candidate: approved for ExoFOP or not.
-- A record of their yes only; nothing on the site sends anything to ExoFOP.
CREATE TABLE sky_exofop (
  tic_id INTEGER PRIMARY KEY,
  decision TEXT NOT NULL,   -- approved | declined
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  note TEXT
);
