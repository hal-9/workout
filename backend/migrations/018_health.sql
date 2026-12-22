-- P2: private Tageswerte aus Importen und manueller Ernährung. Manuelle
-- Körperwerte bleiben in measurements (eigene Quelle, gewinnt beim Lesen).
CREATE TABLE health_daily_values (
  user_id     INTEGER NOT NULL REFERENCES users(id),
  local_date  TEXT NOT NULL,
  metric      TEXT NOT NULL,
  source      TEXT NOT NULL,
  value       REAL NOT NULL,
  unit        TEXT NOT NULL,
  quality     TEXT NOT NULL DEFAULT 'ok',
  observed_at TEXT NOT NULL,                   -- ISO-UTC, Stand der Lieferung
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, local_date, metric, source)
);
CREATE INDEX idx_health_values_user_date ON health_daily_values (user_id, local_date);

-- Vollständigkeit der Ernährung je Tag und Quelle; „manual“ gewinnt.
CREATE TABLE health_day_status (
  user_id          INTEGER NOT NULL REFERENCES users(id),
  local_date       TEXT NOT NULL,
  source           TEXT NOT NULL,
  nutrition_status TEXT NOT NULL CHECK (nutrition_status IN ('unknown', 'partial', 'complete')),
  observed_at      TEXT NOT NULL,
  UNIQUE (user_id, local_date, source)
);

-- Einstellungen gelten ab einem Datum, damit Berichte alter Wochen stabil bleiben.
CREATE TABLE health_settings (
  user_id       INTEGER NOT NULL REFERENCES users(id),
  valid_from    TEXT NOT NULL,
  settings_json TEXT NOT NULL,
  PRIMARY KEY (user_id, valid_from)
);

-- Schreib-Verbindungen (iOS-Kurzbefehl). Vom Zugang liegt hier nur der SHA-256.
CREATE TABLE health_connections (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  label        TEXT NOT NULL,
  token_digest TEXT NOT NULL UNIQUE,
  metrics_json TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT,
  last_used_at TEXT
);
CREATE INDEX idx_health_connections_user ON health_connections (user_id);
