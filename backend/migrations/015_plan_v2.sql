-- Plan v2: Zeitplan je Plan-Revision, Session-Snapshots, Intervall-Fortschritt,
-- bestätigte Laufstufen, Messprotokoll. Rein additiv: v1-Pläne ohne Schedule
-- bleiben gültig, plans.json_payload bleibt die unveränderliche Revision.
-- plans.schema_version hat keinen CHECK-Constraint (001_init), 2 ist erlaubt.

CREATE TABLE plan_schedules (
  plan_id        INTEGER NOT NULL UNIQUE REFERENCES plans(id),
  user_id        INTEGER NOT NULL REFERENCES users(id),
  start_date     TEXT NOT NULL,                -- lokales Datum 'YYYY-MM-DD'
  timezone       TEXT NOT NULL,
  weeks          INTEGER NOT NULL,
  state          TEXT NOT NULL DEFAULT 'pending'
                 CHECK (state IN ('pending', 'active', 'finished', 'cancelled', 'superseded')),
  revision_group INTEGER NOT NULL,             -- plan_id der ersten Revision
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_plan_schedules_user_state ON plan_schedules (user_id, state);
CREATE INDEX idx_plan_schedules_group ON plan_schedules (revision_group);

-- Session eines v2-Termins: geplantes Datum getrennt vom tatsächlichen Start.
ALTER TABLE sessions ADD COLUMN scheduled_date TEXT;
ALTER TABLE sessions ADD COLUMN training_week INTEGER;
ALTER TABLE sessions ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('normal', 'light', 'short'));
ALTER TABLE sessions ADD COLUMN resolved_json TEXT;
ALTER TABLE sessions ADD COLUMN client_request_id TEXT;
ALTER TABLE sessions ADD COLUMN revision_group INTEGER;

-- Pro Termin höchstens eine aktive oder abgeschlossene Wertung;
-- verworfene Versuche bleiben daneben bestehen.
CREATE UNIQUE INDEX idx_sessions_slot ON sessions (user_id, revision_group, scheduled_date, day_key)
  WHERE scheduled_date IS NOT NULL AND status IN ('active', 'finished');
CREATE UNIQUE INDEX idx_sessions_client_request ON sessions (user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

-- Satz-Logs: Last bei Zeitübungen (Tragen), Bandkennung, Distanz (Lauf).
ALTER TABLE set_logs ADD COLUMN load_kg REAL;
ALTER TABLE set_logs ADD COLUMN band_label TEXT;
ALTER TABLE set_logs ADD COLUMN distance_m INTEGER;

-- RIR ohne RPE erlauben: v2 erfasst nur RIR 0–5 (null = unbekannt).
CREATE TABLE exercise_rpe_new (
  id          INTEGER PRIMARY KEY,
  session_id  INTEGER NOT NULL REFERENCES sessions(id),
  exercise_id TEXT NOT NULL,
  rpe         INTEGER CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10),
  rir         INTEGER CHECK (rir IS NULL OR rir BETWEEN 0 AND 5),
  event_id    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, exercise_id)
);
INSERT INTO exercise_rpe_new (id, session_id, exercise_id, rpe, rir, created_at, updated_at)
  SELECT id, session_id, exercise_id, rpe, rir, created_at, updated_at FROM exercise_rpe;
DROP TABLE exercise_rpe;
ALTER TABLE exercise_rpe_new RENAME TO exercise_rpe;

-- Laufender Intervall-Timer: Stand je Session und Übung. seq steigt
-- monoton, ältere Ereignisse (Offline-Replay) überschreiben nichts.
CREATE TABLE interval_progress (
  session_id  INTEGER NOT NULL REFERENCES sessions(id),
  exercise_id TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running', 'paused', 'done', 'aborted')),
  segment     TEXT NOT NULL CHECK (segment IN ('work', 'recovery', 'done')),
  round       INTEGER NOT NULL,
  remaining_s INTEGER NOT NULL,
  ends_at     TEXT,                            -- ISO-Zeitpunkt, an dem das Segment endet (nur running)
  elapsed_s   INTEGER NOT NULL DEFAULT 0,
  distance_m  INTEGER,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, exercise_id)
);

-- Bestätigte Laufstufe je Intervall und Plan (über Revisionen hinweg).
CREATE TABLE interval_stages (
  user_id        INTEGER NOT NULL REFERENCES users(id),
  revision_group INTEGER NOT NULL,
  interval_key   TEXT NOT NULL,
  stage          INTEGER NOT NULL,
  session_id     INTEGER REFERENCES sessions(id),
  confirmed_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, revision_group, interval_key)
);

-- Freiwilliges Messprotokoll je lokalem Datum. NULL = unbekannt, 0 ist ein Wert.
CREATE TABLE measurements (
  user_id         INTEGER NOT NULL REFERENCES users(id),
  local_date      TEXT NOT NULL,
  weight_kg       REAL,
  waist_cm        REAL,
  pushups         INTEGER,
  pullups         INTEGER,
  hang_s          INTEGER,
  squats          INTEGER,
  longest_run_min REAL,
  vo2max          REAL,
  steps           INTEGER,
  recovery        INTEGER CHECK (recovery IS NULL OR recovery BETWEEN 1 AND 10),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, local_date)
);

-- Begleitziele (Schritte) separat im Profil — keine Trainingstermine.
ALTER TABLE users ADD COLUMN companion_goals_json TEXT;
