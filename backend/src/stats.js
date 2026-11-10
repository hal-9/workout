import { isCooldown } from 'shared/exerciseProgress';
import { bestsForExercise, mergeBests, pickRecord, sessionMetrics, sessionTonnage } from 'shared/records';
import { activePlan, exerciseMetaForUser, finishedSessions, utcMondayOf } from './sessionExercises.js';

const SESSION_WINDOW_DAYS = 84; // 12 Wochen für Heatmap und Tonnage-Trend
const MUSCLE_WINDOW_DAYS = 28;

// SQL-Timestamp (UTC) vor `days` Tagen — vergleichbar mit finished_at als String.
function cutoff(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
}

export function buildStatsForUser(db, userId) {
  const active = activePlan(db, userId);
  if (!active) return null;
  const { plan } = active;

  const meta = exerciseMetaForUser(db, userId);
  const allSessions = finishedSessions(db, userId);
  const sessionCutoff = cutoff(SESSION_WINDOW_DAYS);
  const recentSessions = allSessions.filter((session) => session.finished_at >= sessionCutoff);

  // Pro Session: Tonnage (nur Gewichtsübungen) und Satzzahl ohne Cooldown.
  const sessions = recentSessions.map((session) => {
    let tonnage = 0;
    let sets = 0;
    for (const [exerciseId, exerciseSets] of session.setsByExercise) {
      const exercise = meta.get(exerciseId);
      if (!exercise) continue;
      sets += exerciseSets.length;
      tonnage += sessionTonnage(exercise, exerciseSets);
    }
    return {
      session_id: session.session_id,
      day_key: session.day_key,
      finished_at: session.finished_at,
      tonnage_kg: Math.round(tonnage),
      sets,
    };
  });

  const muscleCutoff = cutoff(MUSCLE_WINDOW_DAYS);

  const byMuscle = new Map();
  for (const session of recentSessions) {
    if (session.finished_at < muscleCutoff) continue;
    for (const [exerciseId, exerciseSets] of session.setsByExercise) {
      const exercise = meta.get(exerciseId);
      if (!exercise) continue;
      const key = exercise.muscle || 'Sonstige';
      const entry = byMuscle.get(key) ?? { muscle: key, sets: 0, tonnage_kg: 0 };
      entry.sets += exerciseSets.length;
      entry.tonnage_kg += sessionTonnage(exercise, exerciseSets);
      byMuscle.set(key, entry);
    }
  }
  const volume_by_muscle = [...byMuscle.values()]
    .map((entry) => ({ ...entry, tonnage_kg: Math.round(entry.tonnage_kg) }))
    .sort((a, b) => b.sets - a.sets);

  // Bestwerte über die gesamte Historie, nur Übungen des aktiven Plans.
  const records = [];
  for (const day of plan.days ?? []) {
    for (const exercise of day.exercises ?? []) {
      if (isCooldown(exercise)) continue;
      const bests = bestsForExercise(exercise, allSessions);
      const sessionsCount = allSessions.filter(
        (s) => s.setsByExercise.get(exercise.id)?.length
      ).length;
      if (!sessionsCount) continue;
      records.push({
        exercise_id: exercise.id,
        name: exercise.name,
        muscle: exercise.muscle,
        type: exercise.type,
        sessions_count: sessionsCount,
        ...bests,
      });
    }
  }

  return {
    plan_id: active.id,
    plan_days: plan.days?.length ?? 0,
    window_days: SESSION_WINDOW_DAYS,
    muscle_window_days: MUSCLE_WINDOW_DAYS,
    sessions,
    volume_by_muscle,
    records,
  };
}

/**
 * Wochen-Aggregate über die gesamte Historie für den Trainingsbaum:
 * ein Ast pro Trainingswoche, Blüten = PRs, Früchte = Max-Tests.
 * PRs werden chronologisch rekonstruiert (sie sind nirgends persistiert);
 * die erste Session einer Übung zählt nie als PR — wie detectNewRecords.
 */
export function buildTreeForUser(db, userId) {
  const meta = exerciseMetaForUser(db, userId);
  const sessions = finishedSessions(db, userId);

  const weeks = new Map();
  const bests = new Map();
  function weekEntry(weekStart) {
    if (!weeks.has(weekStart)) {
      weeks.set(weekStart, { week_start: weekStart, workouts: 0, tonnage_kg: 0, prs: 0, max_tests: 0 });
    }
    return weeks.get(weekStart);
  }

  for (const session of sessions) {
    const entry = weekEntry(utcMondayOf(session.finished_at));
    entry.workouts += 1;
    for (const [exerciseId, sets] of session.setsByExercise) {
      const exercise = meta.get(exerciseId);
      if (!exercise) continue;
      entry.tonnage_kg += sessionTonnage(exercise, sets);
      const metrics = sessionMetrics(exercise, sets);
      const previous = bests.get(exerciseId);
      if (previous && pickRecord(exercise, metrics, previous)) entry.prs += 1;
      bests.set(exerciseId, mergeBests(previous, metrics));
    }
  }

  const tests = db.prepare('SELECT date FROM max_tests WHERE user_id = ?').all(userId);
  for (const test of tests) {
    weekEntry(utcMondayOf(`${test.date} 00:00:00`)).max_tests += 1;
  }

  return [...weeks.values()]
    .map((week) => ({ ...week, tonnage_kg: Math.round(week.tonnage_kg) }))
    .sort((a, b) => (a.week_start < b.week_start ? -1 : 1));
}
