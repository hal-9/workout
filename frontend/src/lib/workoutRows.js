import { fromInputValue, toInputValue } from 'shared/duration';
import { DEFAULT_BAND_KG, isBandAssisted } from 'shared/bandAssist';
import { isCooldownExercise } from './cooldown.js';
import { parseTargetReps } from './exerciseCompare.js';
import { lightWeight, lightenExercise } from './lightMode.js';
import { stepForExercise } from './equipment.js';
import { applyBigNumber, plannedSetCount } from './setRows.js';

// Die Satz-Zeilen eines Workouts: wie sie entstehen (Plan, Historie,
// fortgesetzte Session, leichte Version), wie sie sich ändern und welchen
// Wert eine Zeile trägt. Alles rein — der Screen hält nur den State.

const isDuration = (exercise) => exercise.type === 'time' || exercise.type === 'cardio';
const isEmpty = (value) => value === '' || value == null;

/** Feld der großen Zahl: Dauer bei Zeit/Cardio, sonst Wiederholungen. */
export function bigField(exercise) {
  return isDuration(exercise) ? 'duration' : 'reps';
}

// Plan-Zielwert der großen Zahl in Anzeige-Einheit, '' wenn der Plan keinen hat.
function bigTarget(exercise) {
  return isDuration(exercise)
    ? toInputValue(exercise.target_seconds, exercise.type)
    : parseTargetReps(exercise.target_reps)?.min ?? '';
}

export function buildRows(exercise, prefillSets, resumedSets, light = false) {
  const source = resumedSets?.length ? resumedSets : prefillSets;
  // Leichte Version: −1 Satz, −10 % Gewicht — Prefill-Länge zählt dann nicht mehr,
  // sonst würde der gestrichene Satz über die Historie wieder auftauchen.
  const applyLight = light && !isCooldownExercise(exercise);
  const planned = applyLight ? lightenExercise(exercise) : exercise;
  const defaultWeight = planned.default_weight_kg ?? '';
  const rows = [];
  const count = Math.max(plannedSetCount(planned), (applyLight ? resumedSets?.length : source?.length) || 0);
  for (let i = 1; i <= count; i++) {
    const fromSource = source?.find((s) => s.set_number === i);
    const isResumed = resumedSets?.some((s) => s.set_number === i);
    let weight = fromSource?.weight_kg ?? defaultWeight;
    if (applyLight && !isResumed && exercise.type === 'wt' && fromSource?.weight_kg != null) {
      weight = lightWeight(fromSource.weight_kg, stepForExercise(exercise));
    }
    rows.push({
      set_number: i,
      reps: fromSource?.reps ?? '',
      weight_kg: weight,
      duration: toInputValue(
        fromSource?.duration_s ?? (isCooldownExercise(exercise) ? exercise.target_seconds : null),
        exercise.type
      ),
      set_type: fromSource?.set_type ?? 'working',
      superset_group: fromSource?.superset_group ?? null,
      // Bänder: letzter Stand aus der Historie, sonst 0 — das Ziel ist ohne.
      band_count: fromSource?.band_count ?? '',
      band_kg: fromSource?.band_kg ?? '',
      // v2 Tragen: Last je Hand aus der Historie (nur wenn vorhanden).
      ...(fromSource?.load_kg != null && { load_kg: fromSource.load_kg }),
      logged: Boolean(isResumed),
    });
  }
  return rows;
}

/** Leichte Version an/aus: offene Zeilen neu aus dem Plan, erledigte bleiben. */
export function rebuildOpenRows(exercise, prefillSets, prevRows, light) {
  const byNumber = new Map(buildRows(exercise, prefillSets, null, light).map((r) => [r.set_number, r]));
  for (const r of prevRows ?? []) {
    if (r.logged) byNumber.set(r.set_number, r);
  }
  return [...byNumber.values()].sort((a, b) => a.set_number - b.set_number);
}

/**
 * Leere Felder einer Zeile, für die der Plan einen Zielwert hat. Eine leere
 * Zeile zeigt diesen Wert an — er muss auch gespeichert werden, sonst postet
 * „Satz geschafft" einen leeren Wert.
 */
export function missingTargets(exercise, row) {
  const updates = {};
  const field = bigField(exercise);
  const target = bigTarget(exercise);
  if (isEmpty(row[field]) && target !== '') updates[field] = String(target);
  if (exercise.type === 'wt' && isEmpty(row.weight_kg) && exercise.default_weight_kg != null) {
    updates.weight_kg = exercise.default_weight_kg;
  }
  return updates;
}

/** Die Zeile mit den Werten, die sie anzeigt und speichert. */
export function effectiveRow(exercise, row) {
  const updates = missingTargets(exercise, row);
  return Object.keys(updates).length ? { ...row, ...updates } : row;
}

export function rowPayload(exercise, rawRow) {
  const row = effectiveRow(exercise, rawRow);
  return {
    exercise_id: exercise.id,
    set_number: row.set_number,
    reps: exercise.type === 'bw' || exercise.type === 'wt' ? Number(row.reps) || null : null,
    weight_kg: exercise.type === 'wt' ? Number(row.weight_kg) || null : null,
    duration_s: isDuration(exercise) ? fromInputValue(row.duration, exercise.type) : null,
    set_type: row.set_type ?? 'working',
    superset_group: row.superset_group ?? null,
    ...(isBandAssisted(exercise) && {
      band_count: Number(row.band_count) || 0,
      band_kg: Number(row.band_kg) || DEFAULT_BAND_KG,
    }),
  };
}

/**
 * Einen Wert einer Zeile ändern. `field`: 'big' (Wdh. bzw. Dauer),
 * 'weight_kg', 'band_count' oder 'band_kg'. `change`: `{ delta }` rechnet auf
 * dem aktuellen Wert, `{ value }` setzt ihn. Große Zahl und Bänder gelten auch
 * für folgende offene Sätze mit gleichem Wert, das Gewicht bewusst nicht.
 */
export function editRow(exercise, rows, index, field, change) {
  const emptyValue = field === 'band_kg' ? DEFAULT_BAND_KG : 0;
  const resolve = 'delta' in change ? (current) => current + change.delta : () => Number(change.value) || emptyValue;
  if (field === 'weight_kg') {
    const current = Number(rows[index]?.weight_kg) || 0;
    const next = Math.max(0, Math.round(resolve(current) * 10) / 10);
    return rows.map((s, i) => (i === index ? { ...s, weight_kg: next } : s));
  }
  if (field === 'big') return applyBigNumber(rows, index, bigField(exercise), resolve, bigTarget(exercise));
  return applyBigNumber(rows, index, field, resolve, emptyValue);
}

export function setLogged(rows, index, logged) {
  return rows.map((s, i) => (i === index ? { ...s, logged } : s));
}

export function addRow(exercise, rows) {
  const last = rows[rows.length - 1];
  return [
    ...rows,
    {
      set_number: rows.length + 1,
      reps: '',
      weight_kg: exercise.default_weight_kg ?? '',
      duration: '',
      set_type: 'working',
      band_count: last?.band_count ?? '',
      band_kg: last?.band_kg ?? '',
      logged: false,
    },
  ];
}

/** Nur offene Sätze am Ende der Reihe — sonst bleibt alles, wie es ist. */
export function removeOpenRow(rows, index) {
  if (rows.length <= 1 || rows.slice(index).some((r) => r.logged)) return rows;
  return rows.filter((_, i) => i !== index).map((r, i) => ({ ...r, set_number: i + 1 }));
}

/** Der Satz, der als Nächstes dran ist: erster offener, sonst der letzte. */
export function activeIndex(rows) {
  const idx = rows.findIndex((r) => !r.logged);
  return idx === -1 ? rows.length - 1 : idx;
}

export function isExerciseDone(rows) {
  return Boolean(rows?.length) && rows.every((r) => r.logged);
}

/** Stand des Workouts über alle Übungen — Grundlage für Zähler und Haupt-Aktion. */
export function workoutProgress(mainExercises, cooldownExercises, setsByExercise) {
  const rowsOf = (ex) => setsByExercise[ex.id] ?? [];
  const totalPlannedSets = mainExercises.reduce((sum, ex) => sum + plannedSetCount(ex), 0);
  const loggedSetCount = mainExercises.reduce((sum, ex) => sum + rowsOf(ex).filter((r) => r.logged).length, 0);
  return {
    totalPlannedSets,
    loggedSetCount,
    mainDone: mainExercises.length > 0 && loggedSetCount >= totalPlannedSets,
    cooldownDone: cooldownExercises.filter((ex) => rowsOf(ex).some((r) => r.logged)).length,
    doneExerciseCount: mainExercises.filter((ex) => isExerciseDone(rowsOf(ex))).length,
    anyExerciseLogged: mainExercises.some((ex) => rowsOf(ex).some((r) => r.logged)),
    nextOpenExercise: mainExercises.find((ex) => !isExerciseDone(rowsOf(ex))) ?? null,
  };
}

// Vorgabe fürs Workout aus /history: `targets` (letztes Mal, ggf. mit
// übernommenem Plan-Schritt), ältere Server liefern nur `prefill`.
export function targetSetsFor(historyRes, exerciseId) {
  return historyRes?.targets?.[exerciseId] ?? historyRes?.prefill?.[exerciseId];
}
