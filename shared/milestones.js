import { addDays, dayNumber } from './planCalendar.js';

// Meilensteine (P5.1): nur aus eindeutig belegten Ereignissen. Freie,
// erhöhte und unterstützte Varianten sind verschiedene Dinge — im Zweifel zählt
// ein Satz nicht.

export const MILESTONES = {
  first_workout: { label: 'Erstes Workout' },
  four_weeks: { label: 'Vier regelmäßige Wochen' },
  ten_pushups: { label: 'Zehn freie Liegestütze' },
  first_pullup: { label: 'Erster freier Klimmzug' },
  run_30: { label: '30 Minuten am Stück gelaufen' },
  ten_short: { label: 'Zehn Kurztrainings' },
  return_after_pause: { label: 'Zurück nach einer Pause' },
  workouts_100: { label: '100 Einheiten' },
  first_block: { label: 'Erster Trainingsblock abgeschlossen' },
};

const FREE_NAMES = {
  ten_pushups: /^liegest(ü|ue)tzen?$/i,
  first_pullup: /^klimmz(ug|üge)$/i,
};

/** Ist die Übung zweifelsfrei die freie Variante? Name exakt, kein Band, Körpergewicht. */
export function isFreeVariant(rule, exercise) {
  return Boolean(exercise) && exercise.type === 'bw' && !exercise.band_assisted && FREE_NAMES[rule].test(exercise.name?.trim() ?? '');
}

const first = (list) => [...list].sort((a, b) => (a.date < b.date ? -1 : 1))[0] ?? null;

/**
 * input: {
 *   sessions: [{ date, mode }]            beendet, chronologisch
 *   weeks: [{ monday, met, paused }]      abgeschlossene Wochen, chronologisch
 *   sets: [{ date, reps, exercise }]
 *   measurements: [{ date, pushups, pullups }]
 *   runs: [{ date, continuous_min }]
 *   pauses: [{ id, to_date, paused_slots }]
 *   blocks: [{ id, end_date, done, planned }]
 * } → [{ rule, period, achieved_on }]
 */
export function evaluateMilestones(input) {
  const out = [];
  const add = (rule, achieved_on, period = '') => achieved_on && out.push({ rule, period, achieved_on });
  const { sessions } = input;
  add('first_workout', sessions[0]?.date);
  add('workouts_100', sessions[99]?.date);
  add('ten_short', sessions.filter((s) => s.mode === 'short')[9]?.date);

  let run = 0;
  let previous = null;
  for (const week of input.weeks) {
    // Pausierte Wochen unterbrechen die Serie nicht, zählen aber auch nicht mit.
    if (previous && dayNumber(week.monday) - dayNumber(previous) !== 7) run = 0;
    previous = week.monday;
    if (week.paused) continue;
    run = week.met ? run + 1 : 0;
    if (run === 4) {
      add('four_weeks', addDays(week.monday, 6));
      break;
    }
  }

  for (const [rule, field, reps] of [['ten_pushups', 'pushups', 10], ['first_pullup', 'pullups', 1]]) {
    add(
      rule,
      first([
        ...input.measurements.filter((m) => m[field] >= reps),
        ...input.sets.filter((s) => s.reps >= reps && isFreeVariant(rule, s.exercise)),
      ])?.date
    );
  }
  add('run_30', first(input.runs.filter((r) => r.continuous_min >= 30))?.date);
  for (const pause of input.pauses) {
    if (pause.paused_slots > 0) add('return_after_pause', sessions.find((s) => s.date > pause.to_date)?.date, String(pause.id));
  }
  add('first_block', first(input.blocks.filter((b) => b.planned > 0 && b.done >= Math.ceil(b.planned * 0.75)).map((b) => ({ date: b.end_date })))?.date);
  return out;
}
