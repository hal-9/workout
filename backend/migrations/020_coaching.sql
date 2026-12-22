-- P4.3: eigene Mahlzeiten-Favoriten und Ernährungsangaben.
CREATE TABLE meal_favorites (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  name           TEXT NOT NULL,
  portion        TEXT NOT NULL DEFAULT '',
  kcal           REAL,
  protein_g      REAL,
  prep_minutes   INTEGER,
  diet           TEXT CHECK (diet IS NULL OR diet IN ('vegan', 'vegetarian', 'fish', 'meat')),
  tags_json      TEXT NOT NULL DEFAULT '[]',
  contains_json  TEXT,                         -- NULL = Zutaten nicht angegeben
  free_from_json TEXT NOT NULL DEFAULT '[]',
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_meal_favorites_user ON meal_favorites (user_id);
CREATE TABLE meal_preferences (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id),
  diet          TEXT CHECK (diet IS NULL OR diet IN ('vegan', 'vegetarian', 'fish', 'meat')),
  excluded_json TEXT NOT NULL DEFAULT '[]'
);

-- P4.4: Einwilligungen (einzeln widerrufbar), Entscheidungen zu Vorschlägen,
-- Antworten auf Rückfragen und optional formulierte Texte.
CREATE TABLE coach_consents (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  scope      TEXT NOT NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, scope)
);
CREATE TABLE coach_decisions (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  fact_id    TEXT NOT NULL,
  decision   TEXT NOT NULL CHECK (decision IN ('dismissed', 'later', 'answered')),
  answer     TEXT,
  until      TEXT,                             -- „später“: ab diesem Tag wieder zeigen
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, fact_id)
);
CREATE TABLE coach_texts (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  period_key TEXT NOT NULL,
  facts_hash TEXT NOT NULL,
  text_json  TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, period_key)
);
