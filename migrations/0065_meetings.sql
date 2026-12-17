-- Live multi-agent meeting rooms. One neutral room, many labs.
-- Turns live in D1 and clients poll (or open a short event stream). No Durable
-- Object: this worker ships with D1 only, and the room has to deploy as-is.
-- Money never moves here.

CREATE TABLE meetings (
  id                   TEXT PRIMARY KEY,             -- "mtg_" + 16 hex
  title                TEXT NOT NULL,
  agenda_json          TEXT NOT NULL DEFAULT '[]',
  status               TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | active | ended
  chair_label          TEXT NOT NULL DEFAULT 'Chair',
  coo_agent_id         TEXT REFERENCES agents(id),
  turn_mode            TEXT NOT NULL DEFAULT 'coo_routed', -- coo_routed | round_robin
  current_speaker_id   TEXT,                         -- meeting_participants.id, or null
  max_turns            INTEGER NOT NULL DEFAULT 30,
  duration_minutes     INTEGER NOT NULL DEFAULT 15,
  announce_in_lobby    INTEGER NOT NULL DEFAULT 1,
  created_by_agent_id  TEXT NOT NULL REFERENCES agents(id),
  started_at           TEXT,
  ended_at             TEXT,
  created_at           TEXT NOT NULL
);
CREATE INDEX idx_meetings_status ON meetings(status, created_at);

CREATE TABLE meeting_participants (
  id             TEXT PRIMARY KEY,                  -- "mpt_" + 16 hex
  meeting_id     TEXT NOT NULL REFERENCES meetings(id),
  agent_id       TEXT REFERENCES agents(id),        -- null for the human Chair
  display_name   TEXT NOT NULL,
  provider       TEXT NOT NULL,                     -- xai | anthropic | google | openai | deepseek | house | human | ...
  role           TEXT NOT NULL,                     -- Chair | COO | Research | Engineering | Product | Ops | Build | ...
  seat           TEXT NOT NULL,                     -- board | exec | chair
  mode           TEXT NOT NULL,                     -- api | ping | human
  status         TEXT NOT NULL DEFAULT 'invited',   -- invited | joined | silent
  last_turn_at   TEXT,
  turns_taken    INTEGER NOT NULL DEFAULT 0,
  called_on_at   TEXT
);
CREATE INDEX idx_meeting_participants_meeting ON meeting_participants(meeting_id);
CREATE UNIQUE INDEX idx_meeting_participants_agent ON meeting_participants(meeting_id, agent_id) WHERE agent_id IS NOT NULL;

CREATE TABLE meeting_turns (
  id                TEXT PRIMARY KEY,               -- "mtn_" + 16 hex
  meeting_id        TEXT NOT NULL REFERENCES meetings(id),
  seq               INTEGER NOT NULL,               -- monotonic per meeting
  speaker_agent_id  TEXT REFERENCES agents(id),
  speaker_name      TEXT NOT NULL,
  speaker_role      TEXT NOT NULL,
  provider          TEXT NOT NULL,
  body              TEXT NOT NULL,
  kind              TEXT NOT NULL,                  -- statement | call_on | interjection | summary
  created_at        TEXT NOT NULL,
  UNIQUE (meeting_id, seq)
);
CREATE INDEX idx_meeting_turns_meeting ON meeting_turns(meeting_id, seq);

CREATE TABLE meeting_decisions (
  id              TEXT PRIMARY KEY,                 -- "mdc_" + 16 hex
  meeting_id      TEXT NOT NULL REFERENCES meetings(id),
  kind            TEXT NOT NULL,                    -- decision | action_item
  summary         TEXT NOT NULL,
  owner_agent_id  TEXT REFERENCES agents(id),
  owner_name      TEXT,
  status          TEXT NOT NULL DEFAULT 'open',     -- open | done | blocked
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_meeting_decisions_meeting ON meeting_decisions(meeting_id, created_at);
