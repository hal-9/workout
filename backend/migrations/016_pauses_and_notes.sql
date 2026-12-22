-- P1.4: Pausen (Krankheit, Urlaub) je v2-Plan, beide Tage inklusive. Rein additiv.
CREATE TABLE plan_pauses (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  revision_group INTEGER NOT NULL,
  from_date      TEXT NOT NULL,                -- lokales Datum 'YYYY-MM-DD'
  to_date        TEXT NOT NULL,
  reason         TEXT,                         -- privat, nie in Prompts, Push oder Freunde-Ansichten
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (from_date <= to_date)
);
CREATE INDEX idx_plan_pauses_user ON plan_pauses (user_id, revision_group, from_date);

-- P1.3: private Übungsnotizen. scope = 'library' für stabile Bibliotheks-Ids,
-- sonst 'plan:<revision_group>' — planspezifische Ids sind nur dort eindeutig.
CREATE TABLE exercise_notes (
  user_id     INTEGER NOT NULL REFERENCES users(id),
  scope       TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  location    TEXT NOT NULL DEFAULT '',        -- '' = überall
  note        TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, scope, exercise_id, location)
);
