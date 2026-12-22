-- P3.1: persönliche Ziele. Eine Änderung schließt die alte Zeile und legt eine
-- neue an — frühere Wochen bleiben mit dem damals gültigen Ziel lesbar.
CREATE TABLE goals (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  metric         TEXT NOT NULL,
  direction      TEXT NOT NULL CHECK (direction IN ('increase', 'decrease', 'range')),
  target_min     REAL,
  target_max     REAL,
  unit           TEXT NOT NULL,
  baseline_value REAL,
  baseline_date  TEXT,
  start_date     TEXT NOT NULL,
  end_date       TEXT,                         -- letzter gültiger Tag, NULL = offen
  archived_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_goals_user_metric ON goals (user_id, metric, start_date);

-- P3.2: Checkpoints. Messwerte liegen in measurements (measured_on verweist),
-- hier stehen nur Stand, ausgelassene Tests und Antworten.
CREATE TABLE plan_checkpoints (
  user_id        INTEGER NOT NULL REFERENCES users(id),
  revision_group INTEGER NOT NULL,
  week           INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('draft', 'skipped', 'done')),
  measured_on    TEXT,
  tests_json     TEXT NOT NULL DEFAULT '[]',
  skipped_json   TEXT NOT NULL DEFAULT '[]',
  answers_json   TEXT NOT NULL DEFAULT '{}',
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, revision_group, week)
);
