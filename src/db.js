import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS departments (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  jurisdiction  TEXT NOT NULL,            -- e.g. "Punjab", "Chandigarh UT", "Union"
  UNIQUE (name, jurisdiction)
);

-- Only the public, official-capacity facts about an officer are stored.
-- No home address, family, phone, or other private data — by design.
CREATE TABLE IF NOT EXISTS officials (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  designation   TEXT NOT NULL,            -- e.g. "Sub-Divisional Magistrate"
  grade         TEXT,                     -- service grade / pay level
  office        TEXT NOT NULL,            -- public office location, e.g. "SDM Office, Kharar"
  department_id INTEGER NOT NULL REFERENCES departments(id),
  employee_code TEXT UNIQUE,              -- public service ID, used for claim/verification
  claimed       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  phone_hash    TEXT NOT NULL UNIQUE,     -- salted hash; raw phone never stored
  role          TEXT NOT NULL DEFAULT 'citizen', -- citizen | official | moderator
  official_id   INTEGER REFERENCES officials(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS otps (
  phone_hash    TEXT PRIMARY KEY,
  code_hash     TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token         TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  expires_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
  id               INTEGER PRIMARY KEY,
  official_id      INTEGER NOT NULL REFERENCES officials(id),
  user_id          INTEGER NOT NULL REFERENCES users(id),
  responsiveness   INTEGER NOT NULL CHECK (responsiveness BETWEEN 1 AND 5),
  integrity        INTEGER NOT NULL CHECK (integrity      BETWEEN 1 AND 5),
  competence       INTEGER NOT NULL CHECK (competence     BETWEEN 1 AND 5),
  courtesy         INTEGER NOT NULL CHECK (courtesy       BETWEEN 1 AND 5),
  timeliness       INTEGER NOT NULL CHECK (timeliness     BETWEEN 1 AND 5),
  service_type     TEXT NOT NULL,         -- what the citizen came for
  service_ref      TEXT,                  -- application / grievance number (verifies a real interaction)
  interaction_date TEXT NOT NULL,         -- YYYY-MM-DD
  body             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'published', -- published | under_review | removed
  flag_count       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reviews_official ON reviews(official_id, status);

-- Right of reply: the official (once they claim their profile) can respond publicly.
CREATE TABLE IF NOT EXISTS responses (
  id           INTEGER PRIMARY KEY,
  review_id    INTEGER NOT NULL UNIQUE REFERENCES reviews(id),
  official_id  INTEGER NOT NULL REFERENCES officials(id),
  body         TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS flags (
  review_id  INTEGER NOT NULL REFERENCES reviews(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  reason     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (review_id, user_id)
);

-- Append-only audit trail of every moderation decision.
CREATE TABLE IF NOT EXISTS moderation_log (
  id          INTEGER PRIMARY KEY,
  review_id   INTEGER NOT NULL REFERENCES reviews(id),
  actor_id    INTEGER REFERENCES users(id),
  action      TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export function openDb(path = process.env.RYO_DB || 'ryo.db') {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}
