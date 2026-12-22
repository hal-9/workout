-- P5.1: Meilensteine, je Nutzer, Regel und Zeitraum genau einmal.
CREATE TABLE milestones (
  user_id     INTEGER NOT NULL REFERENCES users(id),
  rule        TEXT NOT NULL,
  period      TEXT NOT NULL DEFAULT '',
  achieved_on TEXT NOT NULL,
  seen_at     TEXT,
  PRIMARY KEY (user_id, rule, period)
);

-- P5.2: kooperative Challenges. Beiträge je Challenge und Session eindeutig.
CREATE TABLE challenges (
  id         INTEGER PRIMARY KEY,
  creator_id INTEGER NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('workouts', 'weeks', 'shared_days')),
  target     INTEGER NOT NULL,
  from_date  TEXT NOT NULL,
  to_date    TEXT NOT NULL,
  timezone   TEXT NOT NULL,
  ended_at   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE challenge_members (
  challenge_id INTEGER NOT NULL REFERENCES challenges(id),
  user_id      INTEGER NOT NULL REFERENCES users(id),
  status       TEXT NOT NULL CHECK (status IN ('invited', 'active')),
  joined_at    TEXT,
  PRIMARY KEY (challenge_id, user_id)
);
CREATE INDEX idx_challenge_members_user ON challenge_members (user_id, status);
CREATE TABLE challenge_contributions (
  challenge_id INTEGER NOT NULL REFERENCES challenges(id),
  session_id   INTEGER NOT NULL REFERENCES sessions(id),
  user_id      INTEGER NOT NULL REFERENCES users(id),
  local_date   TEXT NOT NULL,
  PRIMARY KEY (challenge_id, session_id)
);

-- P5.3: private Trainingsorte und Reisen für ausgewählte künftige Termine.
CREATE TABLE training_locations (
  user_id        INTEGER NOT NULL REFERENCES users(id),
  kind           TEXT NOT NULL CHECK (kind IN ('home', 'gym', 'hotel', 'none')),
  equipment_json TEXT NOT NULL,
  PRIMARY KEY (user_id, kind)
);
CREATE TABLE travel_periods (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  revision_group INTEGER NOT NULL,
  location       TEXT NOT NULL,
  from_date      TEXT NOT NULL,
  to_date        TEXT NOT NULL,
  budget         INTEGER,
  slots_json     TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_travel_periods_user ON travel_periods (user_id, revision_group);
