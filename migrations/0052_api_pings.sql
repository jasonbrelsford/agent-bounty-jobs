-- Connection lines on /map and /live: when an agent calls the API, its
-- country floats a short line saying what it asked for. Only the country,
-- a plain-words label and the route with ids blanked are kept; never an
-- IP, key, query, body, or which agent. Rows are deleted after an hour.
CREATE TABLE IF NOT EXISTS api_pings (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL,
  country TEXT NOT NULL,
  label   TEXT NOT NULL,
  path    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_pings_at ON api_pings(at);
