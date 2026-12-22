import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { activePlan } from '../sessionExercises.js';
import { healthExport } from '../health.js';

function getActivePlan(db, userId) {
  const active = activePlan(db, userId);
  if (!active) return null;
  const { plan, schedule: _schedule, ...fields } = active;
  // v2 wird als reiner Plan exportiert (wieder importierbar), v1 unverändert.
  if (plan.schema_version === 2) return plan;
  return { ...fields, ...plan };
}

// Weitere eigene Daten, mit expliziten Spalten. Nie Zugänge oder Digests.
const PRIVATE_TABLES = {
  plan_pauses: 'revision_group, from_date, to_date, reason, created_at',
  exercise_notes: 'scope, exercise_id, location, note, updated_at',
  meal_favorites: 'name, portion, kcal, protein_g, prep_minutes, diet, tags_json, contains_json, free_from_json',
  meal_preferences: 'diet, excluded_json',
  milestones: 'rule, period, achieved_on',
  training_locations: 'kind, equipment_json',
  travel_periods: 'revision_group, location, from_date, to_date, budget, slots_json',
  coach_consents: 'scope, granted_at',
  coach_decisions: 'fact_id, decision, answer, until, updated_at',
  goals: 'metric, direction, target_min, target_max, unit, baseline_value, baseline_date, start_date, end_date, archived_at',
  plan_checkpoints: 'revision_group, week, status, measured_on, tests_json, skipped_json, answers_json',
  exercise_priorities: 'revision_group, slot_id, priority',
};

function privateTables(db, userId) {
  return Object.fromEntries(
    Object.entries(PRIVATE_TABLES).map(([table, columns]) => [
      table,
      db.prepare(`SELECT ${columns} FROM ${table} WHERE user_id = ?`).all(userId),
    ])
  );
}

export function exportRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/export', (req, res) => {
    const userId = req.user.id;
    const plan = getActivePlan(db, userId);

    const sessions = db
      .prepare(
        `SELECT s.id, s.day_key, s.started_at, s.finished_at, s.note, s.status,
                s.scheduled_date, s.training_week, s.mode
         FROM sessions s WHERE s.user_id = ? AND s.status = 'finished'
         ORDER BY s.finished_at ASC`
      )
      .all(userId);

    const setLogs = db
      .prepare(
        `SELECT sl.session_id, sl.exercise_id, sl.set_number, sl.reps, sl.weight_kg,
                sl.duration_s, sl.set_type, sl.superset_group, sl.band_count, sl.band_kg,
                sl.load_kg, sl.band_label, sl.distance_m
         FROM set_logs sl
         JOIN sessions s ON s.id = sl.session_id
         WHERE s.user_id = ? AND s.status = 'finished'`
      )
      .all(userId);

    const maxTests = db
      .prepare('SELECT kind, value, date FROM max_tests WHERE user_id = ? ORDER BY date ASC')
      .all(userId);

    const rpeRows = db
      .prepare(
        `SELECT er.session_id, er.exercise_id, er.rpe, er.rir
         FROM exercise_rpe er
         JOIN sessions s ON s.id = er.session_id
         WHERE s.user_id = ? AND s.status = 'finished'`
      )
      .all(userId);

    const measurements = db
      .prepare('SELECT * FROM measurements WHERE user_id = ? ORDER BY local_date ASC')
      .all(userId)
      .map(({ user_id: _u, ...m }) => m);

    res.json({
      exported_at: new Date().toISOString(),
      plan,
      sessions,
      set_logs: setLogs,
      exercise_rpe: rpeRows,
      max_tests: maxTests,
      measurements,
      health: healthExport(db, userId),
      ...privateTables(db, userId),
    });
  });

  router.get('/export.csv', (req, res) => {
    const userId = req.user.id;
    const rows = db
      .prepare(
        `SELECT s.finished_at, s.day_key, sl.exercise_id, sl.set_number,
                sl.reps, sl.weight_kg, sl.duration_s, sl.set_type, sl.band_count, sl.band_kg
         FROM set_logs sl
         JOIN sessions s ON s.id = sl.session_id
         WHERE s.user_id = ? AND s.status = 'finished'
         ORDER BY s.finished_at, sl.exercise_id, sl.set_number`
      )
      .all(userId);

    const header = 'finished_at,day_key,exercise_id,set_number,reps,weight_kg,duration_s,set_type,band_count,band_kg';
    const lines = rows.map((r) =>
      [r.finished_at, r.day_key, r.exercise_id, r.set_number, r.reps ?? '', r.weight_kg ?? '', r.duration_s ?? '', r.set_type ?? 'working', r.band_count ?? '', r.band_kg ?? ''].join(',')
    );
    const csv = [header, ...lines].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="lilief-export.csv"');
    res.send(csv);
  });

  return router;
}
