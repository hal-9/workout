import { parseTargetReps } from './exerciseProgress.js';

// Restzeit und Zeitbudget einer Einheit. Rein, ohne Uhr: Server und Client
// rechnen aus demselben Snapshot dasselbe Ergebnis.

const SECONDS_PER_REP = 4;
const SET_SETUP_SECONDS = 15;
const CHANGE_SECONDS = 60;
export const BUDGET_STEPS = [20, 30, 45, 60];
export const PRIORITIES = ['A', 'B', 'C'];
const MIN_SETS = 2;

const rowsPerSet = (e) => (e.unilateral ? 2 : 1);
const rowCount = (e) => (Number(e.sets) || 0) * rowsPerSet(e);

function rowSeconds(e) {
  if (e.type === 'time' || e.type === 'cardio') return Number(e.target_seconds) || 30;
  const reps = parseTargetReps(e.target_reps);
  return (reps ? (reps.min + reps.max) / 2 : 10) * SECONDS_PER_REP + SET_SETUP_SECONDS;
}

/** Sekunden für die offenen Sätze. Pausen liegen zwischen Sätzen — nach dem letzten keine. */
export function exerciseSeconds(e, loggedRows = 0) {
  const open = Math.max(0, rowCount(e) - loggedRows);
  if (!open) return 0;
  const openSets = Math.ceil(open / rowsPerSet(e));
  return open * rowSeconds(e) + (openSets - 1) * (Number(e.rest_seconds) || 0);
}

/** Rohschätzung: Sätze, Intervalle, Pausen und ein Wechsel zwischen offenen Übungen. */
export function rawSeconds(exercises, completed = {}) {
  const open = exercises.map((e) => exerciseSeconds(e, completed[e.id] ?? 0)).filter(Boolean);
  return open.reduce((a, b) => a + b, 0) + Math.max(0, open.length - 1) * CHANGE_SECONDS;
}

/**
 * Restzeit als Spanne in Minuten. Grundlage ist der Median vergleichbarer
 * Einheiten, sonst der Bereich im Plan; `source` sagt, was davon es ist.
 * full = alle Übungen der Einheit, remaining = die (evtl. gekürzten) offenen.
 */
export function estimateMinutes({ full, remaining = full, completed = {}, minutes = null, median = null }) {
  const left = rawSeconds(remaining, completed);
  if (!left) return { min: 0, max: 0, source: median ? 'history' : minutes ? 'plan' : 'estimate' };
  const raw = left / 60;
  const share = left / (rawSeconds(full) || left);
  const range = median ? [median * 0.9, median * 1.1] : minutes ?? null;
  const [min, max] = range ? range.map((m) => m * share) : [raw * 0.85, raw * 1.15];
  const low = Math.max(1, Math.round(min));
  return { min: low, max: Math.max(low, Math.round(max)), source: median ? 'history' : minutes ? 'plan' : 'estimate' };
}

const isStrength = (e) => e.phase === 'main' && (e.type === 'wt' || e.type === 'bw');

/**
 * Priorität je slot_id: eigene Angabe, sonst Hauptübungen zentral (A), Kondition
 * ergänzend (B), Mobilität und Cooldown optional (C). An einem Lauftag ist das
 * Intervall die Hauptsache.
 */
export function prioritiesFor(exercises, own = {}) {
  const runDay = !exercises.some(isStrength);
  return Object.fromEntries(
    exercises.map((e) => {
      const id = e.slot_id ?? e.id;
      if (own[id]) return [id, own[id]];
      if (e.phase === 'cooldown' || e.phase === 'mobility') return [id, 'C'];
      if (e.phase === 'conditioning') return [id, runDay && e.interval ? 'A' : 'B'];
      return [id, 'A'];
    })
  );
}

/**
 * Einheit auf ein Zeitbudget kürzen. snapshot = Ergebnis von resolveSession,
 * completed = geloggte Zeilen je exercise_id (auch begonnene Intervalle > 0),
 * priorities = { slot_id: 'A'|'B'|'C' }, durations = { median } in Minuten.
 * Begonnenes und Aufwärmen bleiben; erst C, dann B weglassen, zuletzt Sätze
 * bei A bis auf zwei senken (nicht bei „light“ — dort fehlt schon einer).
 */
export function fitSession(snapshot, budgetMinutes, completed = {}, priorities = {}, durations = {}) {
  const full = snapshot.exercises;
  const levels = prioritiesFor(full, priorities);
  // „light“ ist kürzer als der Planbereich — dort zählt die eigene Schätzung.
  const minutes = snapshot.mode === 'light' ? null : snapshot.day.minutes;
  const estimate = (remaining) =>
    estimateMinutes({ full, remaining, completed, minutes, median: durations.median ?? null });
  const removed = [];
  const reduced = [];
  let exercises = full.map((e) => ({ ...e }));
  const result = () => {
    const spent = estimate(exercises);
    return {
      budget: budgetMinutes,
      exercises,
      removed,
      reduced: reduced.filter((r) => r.to < r.from),
      estimate: spent,
      fits: budgetMinutes == null || spent.max <= budgetMinutes,
      min_minutes: spent.max,
    };
  };
  if (budgetMinutes == null) return result();
  const fits = () => estimate(exercises).max <= budgetMinutes;

  for (const level of ['C', 'B']) {
    for (const e of [...exercises].reverse()) {
      if (fits()) return result();
      if (e.phase === 'warmup' || completed[e.id] || levels[e.slot_id ?? e.id] !== level) continue;
      exercises = exercises.filter((x) => x.id !== e.id);
      removed.push({ exercise_id: e.id, name: e.name, sets: e.sets, priority: level, reason: level === 'C' ? 'optional' : 'ergaenzung' });
    }
  }

  if (snapshot.mode !== 'light') {
    let changed = true;
    while (!fits() && changed) {
      changed = false;
      for (const e of [...exercises].reverse()) {
        if (fits()) break;
        const started = Math.ceil((completed[e.id] ?? 0) / rowsPerSet(e));
        if (e.phase !== 'main' || e.interval_stage || e.sets <= Math.max(MIN_SETS, started)) continue;
        const entry = reduced.find((r) => r.exercise_id === e.id);
        if (entry) entry.to = e.sets - 1;
        else reduced.push({ exercise_id: e.id, name: e.name, from: e.sets, to: e.sets - 1, reason: 'zeit' });
        e.sets -= 1;
        changed = true;
      }
    }
  }
  return result();
}

/** Gespeicherte Kürzung ({ removed: [id], sets: { id: n } }) auf Übungen anwenden. */
export function applyBudget(exercises, budget) {
  if (!budget) return exercises;
  const removed = new Set(budget.removed ?? []);
  return exercises
    .filter((e) => !removed.has(e.id))
    .map((e) => (budget.sets?.[e.id] ? { ...e, sets: budget.sets[e.id] } : e));
}
