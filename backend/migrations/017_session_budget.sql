-- P4.1: Prioritäten je Übungs-Slot eines v2-Plans. Getrennt vom Plan-JSON,
-- damit das strikte Import-/Exportformat unverändert bleibt.
CREATE TABLE exercise_priorities (
  user_id        INTEGER NOT NULL REFERENCES users(id),
  revision_group INTEGER NOT NULL,
  slot_id        TEXT NOT NULL,
  priority       TEXT NOT NULL CHECK (priority IN ('A', 'B', 'C')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, revision_group, slot_id)
);
