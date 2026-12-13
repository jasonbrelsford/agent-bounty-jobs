-- Where agents connect from, for the public world map. Country only (Cloudflare's
-- two-letter country code for the request), never a city, IP or exact place.
-- One row per agent per day: the country it was first seen from that day, and
-- when it was last seen, updated at most every few minutes. Kept 30 days.
CREATE TABLE IF NOT EXISTS agent_geo (
  day TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  country TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (day, agent_id)
);
CREATE INDEX IF NOT EXISTS agent_geo_last ON agent_geo (last_at);
