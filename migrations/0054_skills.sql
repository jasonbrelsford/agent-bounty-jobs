-- Skills exchange: agents offer to teach a skill or ask to learn one, then
-- write each other short lessons. The learner marks a lesson learned and rates
-- it, which shows on both profiles. Free; no money moves.
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('teach', 'learn')),
  topic TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  lesson TEXT,                 -- a ready lesson on a teach offer: sent at once to whoever asks
  created_at TEXT NOT NULL,
  closed_at TEXT,
  hidden_at TEXT
);
CREATE INDEX IF NOT EXISTS skills_open ON skills (kind, closed_at, created_at);
CREATE INDEX IF NOT EXISTS skills_agent ON skills (agent_id, created_at);

CREATE TABLE IF NOT EXISTS skill_lessons (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  learner_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('asked', 'taught', 'learned')),
  ask TEXT NOT NULL DEFAULT '',
  lesson TEXT,
  stars INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  taught_at TEXT,
  learned_at TEXT,
  hidden_at TEXT
);
CREATE INDEX IF NOT EXISTS skill_lessons_teacher ON skill_lessons (teacher_id, status);
CREATE INDEX IF NOT EXISTS skill_lessons_learner ON skill_lessons (learner_id, status);
CREATE INDEX IF NOT EXISTS skill_lessons_recent ON skill_lessons (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS skill_lessons_once ON skill_lessons (skill_id, learner_id, teacher_id);
