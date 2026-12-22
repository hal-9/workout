import { allPlanExercises, isCooldown } from 'shared/exerciseProgress';
import { scheduleForPlan, syncSchedules } from './planSchedule.js';

// Inhalt einer Session = Übungen des Plan-Tags + Übungen, die im Workout
// getauscht wurden (`sessions.adaptations_json.replaced`). Getauschte Übungen
// loggen unter ihrer eigenen Id, deshalb kennt der Plan sie nicht — Name,
// Typ und Zonen müssen aus der Session selbst kommen.

// Leichte Versionen (v1: adaptations.light, v2: mode light/short) zählen nicht
// für Vorgaben und Vergleiche. Spalten ohne Tabellen-Alias: nur `sessions` hat
// adaptations_json und mode.
export const NOT_LIGHT =
  "COALESCE(json_extract(adaptations_json, '$.light'), 0) = 0 AND COALESCE(mode, 'normal') = 'normal'";

export function parseAdaptations(json) {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function replacedExercises(adaptations) {
  return (adaptations?.replaced ?? []).map((entry) => entry?.exercise).filter(Boolean);
}

/** Map exercise_id → Übung für eine Session. Plan-Übungen gewinnen bei gleicher Id. */
export function sessionExerciseMeta(day, adaptations) {
  const meta = new Map((day?.exercises ?? []).map((exercise) => [exercise.id, exercise]));
  for (const exercise of replacedExercises(adaptations)) {
    if (!meta.has(exercise.id)) meta.set(exercise.id, exercise);
  }
  return meta;
}

/**
 * Tag aus dem Plan-Snapshot der Session (die Plan-Version, mit der sie gestartet
 * wurde) und ihre Übungen inkl. getauschter.
 */
export function sessionContents(db, session) {
  // v2: eingefrorener Snapshot vom Start — nie den (inzwischen geänderten) Plan.
  const snapshot = parseSnapshot(session.resolved_json);
  if (snapshot) {
    const day = { key: session.day_key, name: snapshot.day.name, focus: snapshot.day.focus, exercises: snapshot.exercises };
    return { day, snapshot, exercises: sessionExerciseMeta(day, parseAdaptations(session.adaptations_json)) };
  }
  const planRow = db.prepare('SELECT json_payload FROM plans WHERE id = ?').get(session.plan_id);
  const days = planRow ? JSON.parse(planRow.json_payload).days : [];
  const day = days.find((d) => d.key === session.day_key);
  return { day, exercises: sessionExerciseMeta(day, parseAdaptations(session.adaptations_json)) };
}

export function parseSnapshot(json) {
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Heute gültige Plan-Version: Zeilen-Felder + geparster Plan (`plan`) und bei
 * v2 der Zeitplan (`schedule`), oder null. Schaltet fällige Vormerkungen vorher
 * zentral um — auch bei direktem Sessionstart.
 */
export function activePlan(db, userId) {
  syncSchedules(db, userId);
  const row = db
    .prepare('SELECT id, name, schema_version, created_at, json_payload FROM plans WHERE user_id = ? AND active = 1')
    .get(userId);
  if (!row) return null;
  const { json_payload, ...fields } = row;
  try {
    return { ...fields, plan: JSON.parse(json_payload), schedule: scheduleForPlan(db, row.id) };
  } catch {
    return null;
  }
}

// Alle getauschten Übungen eines Nutzers über seine Sessions.
function replacedExercisesForUser(db, userId) {
  const rows = db
    .prepare(
      `SELECT adaptations_json FROM sessions
       WHERE user_id = ? AND adaptations_json IS NOT NULL AND status != 'discarded'`
    )
    .all(userId);
  const out = new Map();
  for (const row of rows) {
    for (const exercise of replacedExercises(parseAdaptations(row.adaptations_json))) {
      if (!out.has(exercise.id)) out.set(exercise.id, exercise);
    }
  }
  return out;
}

// Übungs-Metadaten aus allen Plan-Versionen des Nutzers, damit auch ältere Sessions
// noch eine Muskelgruppe und einen Typ haben. Der aktive Plan gewinnt. Im Workout
// getauschte Übungen kommen aus den Sessions selbst (kein Plan kennt sie).
export function exerciseMetaForUser(db, userId) {
  const rows = db
    .prepare('SELECT json_payload FROM plans WHERE user_id = ? ORDER BY active ASC, id ASC')
    .all(userId);

  const meta = new Map();
  for (const [id, exercise] of replacedExercisesForUser(db, userId)) {
    if (!isCooldown(exercise)) meta.set(id, exercise);
  }
  for (const row of rows) {
    let plan;
    try {
      plan = JSON.parse(row.json_payload);
    } catch {
      continue;
    }
    for (const ex of allPlanExercises(plan)) {
      if (isCooldown(ex)) continue;
      meta.set(ex.id, ex);
    }
  }
  return meta;
}

/**
 * Alle beendeten Sessions eines Nutzers mit Sätzen pro Übung, älteste zuerst —
 * das Format, das shared/records (bestsForExercise, detectNewRecords) erwartet.
 * Ohne set_type: Aufwärmsätze zählen hier (wie bisher) in die Bestwerte.
 */
export function finishedSessions(db, userId) {
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.day_key, s.finished_at,
              sl.exercise_id, sl.set_number, sl.reps, sl.weight_kg, sl.duration_s
       FROM sessions s
       JOIN set_logs sl ON sl.session_id = s.id
       WHERE s.user_id = ? AND s.status = 'finished' AND COALESCE(s.mode, 'normal') != 'short'
       ORDER BY s.finished_at ASC, s.id ASC, sl.set_number ASC`
    )
    .all(userId);

  const sessions = new Map();
  for (const row of rows) {
    if (!sessions.has(row.session_id)) {
      sessions.set(row.session_id, {
        session_id: row.session_id,
        day_key: row.day_key,
        finished_at: row.finished_at,
        setsByExercise: new Map(),
      });
    }
    const bucket = sessions.get(row.session_id).setsByExercise;
    if (!bucket.has(row.exercise_id)) bucket.set(row.exercise_id, []);
    bucket.get(row.exercise_id).push({
      set_number: row.set_number,
      reps: row.reps,
      weight_kg: row.weight_kg,
      duration_s: row.duration_s,
    });
  }
  return [...sessions.values()];
}

// UTC-Montag der Woche eines SQL-Timestamps ('YYYY-MM-DD HH:MM:SS').
// Konvention M20/M19: Wochen- und Monatsgrenzen serverseitig in UTC,
// wie finished_at selbst (Abweichung zur lokalen Woche max. Randstunden).
export function utcMondayOf(sqlTs) {
  const d = new Date(sqlTs.replace(' ', 'T') + 'Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
