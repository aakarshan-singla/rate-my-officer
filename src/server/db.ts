import { DatabaseSync } from 'node:sqlite';
import type { Ratings, ReviewStatus, Role } from '../shared/types.ts';

// ---------- row types (mirror the schema below) ----------
export interface DepartmentRow { id: number; name: string; jurisdiction: string }

export interface OfficialRow {
  id: number;
  name: string;
  designation: string;
  grade: string | null;
  office: string;
  department_id: number;
  employee_code: string | null;
  claimed: number;
  created_at: string;
}
export interface OfficialWithDeptRow extends OfficialRow { department_name: string; jurisdiction: string }

export interface UserRow { id: number; phone_hash: string; role: Role; official_id: number | null; created_at: string }
export interface OtpRow { phone_hash: string; code_hash: string; expires_at: number; attempts: number }

export interface ReviewRow extends Ratings {
  id: number;
  official_id: number;
  user_id: number;
  service_type: string;
  service_ref: string | null;
  interaction_date: string;
  body: string;
  status: ReviewStatus;
  flag_count: number;
  created_at: string;
}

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

export type Db = DatabaseSync;

export function openDb(path: string = process.env.RYO_DB ?? 'ryo.db'): Db {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

/** Typed query helpers — node:sqlite returns untyped rows, so the caller names the row shape. */
export function queries(db: Db) {
  return {
    get<T>(sql: string, ...params: SqlParam[]): T | undefined {
      return db.prepare(sql).get(...params) as T | undefined;
    },
    all<T>(sql: string, ...params: SqlParam[]): T[] {
      return db.prepare(sql).all(...params) as T[];
    },
    run(sql: string, ...params: SqlParam[]): { changes: number; lastInsertRowid: number } {
      const r = db.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
  };
}
export type SqlParam = string | number | null;
