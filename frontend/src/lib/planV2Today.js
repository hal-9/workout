import { applyBudget } from 'shared/sessionFit';
import { plannedSetCount } from './setRows.js';
import { rebuildOpenRows, rowPayload } from './workoutRows.js';

// Heute-Ansicht für Pläne mit schema_version 2. Rechenregeln (Sätze, RIR,
// Intervallstufe) stehen im Snapshot aus shared/resolveSession — hier nur Anzeige.

const TAIL_PHASES = new Set(['cooldown', 'mobility']);

/** Reihenfolge bleibt; nur der zusammenhängende Schluss aus Mobilität/Cooldown wandert in den Cooldown-Block. */
export function splitV2Phases(exercises = []) {
  let cut = exercises.length;
  while (cut > 0 && TAIL_PHASES.has(exercises[cut - 1].phase)) cut--;
  return { main: exercises.slice(0, cut), cooldown: exercises.slice(cut) };
}

/** Laufende Session gewinnt, sonst nächster Termin der Woche aus /plan/schedule. */
export function pickSlot(view, active) {
  if (active?.scheduled_date) return { date: active.scheduled_date, day_key: active.day_key };
  const next = view?.next_slot;
  return next ? { date: next.date, day_key: next.day_key } : null;
}

/** Satz mit Last bei Zeitübungen (Tragen): Gewicht je Hand separat, nie als weight_kg. */
export function v2RowPayload(exercise, row) {
  const payload = rowPayload(exercise, row);
  if (exercise.type === 'time' && exercise.timed?.weight_kg != null) {
    payload.load_kg = Number(row.load_kg ?? exercise.timed.weight_kg) || null;
  }
  return payload;
}

/**
 * Pause nach einem geloggten Satz: einseitig erst nach rechts (gerade Satznummer),
 * nach dem letzten Satz keine. 0 = keine Pause.
 */
export function restAfter(exercise, setNumber, rowCount) {
  if (setNumber >= rowCount) return 0;
  if (exercise.unilateral && setNumber % 2) return 0;
  return Number(exercise.rest_seconds) || 0;
}

export const RIR_VALUES = [0, 1, 2, 3, 4, 5];

export function rirLabel(target) {
  return target ? `Ziel RIR ${target[0]}–${target[1]}` : null;
}

// ---- Intervall-Timer: Zustand aus Endzeit rekonstruierbar (Hintergrund, Reload) ----

function segmentSeconds(stage, segment) {
  return segment === 'work' ? stage.work_seconds : stage.recovery_seconds;
}

function elapsedOf(stage, s) {
  const before = (s.round - 1) * (stage.work_seconds + stage.recovery_seconds) + (s.segment === 'recovery' ? stage.work_seconds : 0);
  return before + segmentSeconds(stage, s.segment) - s.remaining_s;
}

export function intervalStart(stage, now) {
  return {
    status: 'running',
    segment: 'work',
    round: 1,
    remaining_s: stage.work_seconds,
    ends_at: new Date(now + stage.work_seconds * 1000).toISOString(),
    elapsed_s: 0,
  };
}

/** Läuft der Timer, Segmente bis `now` weiterschalten. Pausiert/fertig bleibt unverändert. */
export function intervalTick(stage, s, now) {
  if (s.status !== 'running' || !s.ends_at) return s;
  let { segment, round } = s;
  let endsAt = Date.parse(s.ends_at);
  while (now >= endsAt) {
    if (segment === 'work' && stage.recovery_seconds > 0) segment = 'recovery';
    else if (round < stage.rounds) {
      round += 1;
      segment = 'work';
    } else {
      const total = stage.rounds * (stage.work_seconds + stage.recovery_seconds);
      return { status: 'done', segment: 'done', round, remaining_s: 0, ends_at: null, elapsed_s: total };
    }
    endsAt += segmentSeconds(stage, segment) * 1000;
  }
  const next = { status: 'running', segment, round, remaining_s: Math.ceil((endsAt - now) / 1000), ends_at: new Date(endsAt).toISOString() };
  return { ...next, elapsed_s: elapsedOf(stage, next) };
}

export function intervalPause(stage, s, now) {
  const t = intervalTick(stage, s, now);
  if (t.status !== 'running') return t;
  return { ...t, status: 'paused', ends_at: null };
}

export function intervalResume(s, now) {
  if (s.status !== 'paused') return s;
  return { ...s, status: 'running', ends_at: new Date(now + s.remaining_s * 1000).toISOString() };
}

export function intervalStop(stage, s, now) {
  const t = intervalTick(stage, s, now);
  if (t.status === 'done') return t;
  return { ...t, status: 'aborted', ends_at: null };
}

/** Snapshot → Tag-Objekt, wie es Karten, Fokus und Fortschritt erwarten. */
export function snapshotDay(snapshot) {
  if (!snapshot) return null;
  return { key: snapshot.day_key, name: snapshot.day.name, focus: snapshot.day.focus, exercises: snapshot.exercises };
}

export const V2_MODE_LABELS = { normal: 'Normal', light: 'Leicht', short: 'Kurz' };
export const formatMinutes = (m) => (Array.isArray(m) ? `${m[0]}–${m[1]} min` : m ? `~${m} min` : null);
export const formatDay = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
export const formatSpan = ({ min, max }) => (min === max ? `ca. ${min} min` : `ca. ${min}–${max} min`);

/** Zeilen an eine geänderte Satzzahl anpassen: Geloggtes und schon Eingetragenes bleibt. */
export function fitRows(exercise, prefill, previous = []) {
  const planned = plannedSetCount(exercise);
  const kept = new Map(previous.map((r) => [r.set_number, r]));
  return rebuildOpenRows(exercise, prefill, previous, false)
    .filter((r) => r.logged || r.set_number <= planned)
    .map((r) => kept.get(r.set_number) ?? r);
}

// Tag aus dem Snapshot, um ein Zeitbudget gekürzt.
export function budgetDay(snapshot, budget) {
  const day = snapshotDay(snapshot);
  return day && budget ? { ...day, exercises: applyBudget(day.exercises, budget) } : day;
}

export const newEventId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
