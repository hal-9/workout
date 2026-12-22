import { parseTargetReps } from './exerciseProgress.js';
import { workingSets } from './setTypes.js';
import { weightStep } from './equipment.js';

// Progression für v2-Pläne — eigene Regeln je `rule`, die v1-Heuristik läuft
// hier nicht zusätzlich. Grundlage ist immer die letzte normale Einheit mit
// dieser Übung (Variante = eigene Id; light/short zählen nicht). Nur bestätigte
// Empfehlungen ändern den Plan.

export const HOLD_STEP_SECONDS = 5;

const round1 = (v) => Math.round(v * 10) / 10;
const fmtKg = (kg) => `${String(round1(kg)).replace('.', ',')} kg`;

/** Nächstes vorhandenes Gewicht über `from` — Kurzhanteln aus dem Plan-Inventar, sonst Geräteschritt. */
export function nextAvailableWeight(exercise, from, dumbbells = [], unavailable = new Set(), equipment = exercise.equipment) {
  const blocked = (kg) => unavailable.has(`${equipment}|${round1(kg)}`);
  if (equipment === 'kurzhantel') {
    return dumbbells.find((kg) => kg > from && !blocked(kg)) ?? null;
  }
  const next = round1(from + weightStep(exercise));
  return blocked(next) ? null : next;
}

// Alle Arbeitssätze da? Einseitig: links und rechts je Satz.
function completeRows(exercise, sets) {
  const rows = workingSets(sets);
  const expected = exercise.sets * (exercise.unilateral ? 2 : 1);
  const numbers = new Set(rows.map((s) => s.set_number));
  for (let n = 1; n <= expected; n += 1) if (!numbers.has(n)) return null;
  return rows.filter((s) => s.set_number <= expected);
}

const isBig = (from, to) => to - from > 2.5 + 1e-9;

/**
 * Empfehlung für eine Übung oder null.
 * exercise: Übung aus dem Session-Snapshot (Sätze nach Block, rir_target, timed).
 * last: { sets, rir } der letzten normalen Einheit.
 * context: { dumbbells, unavailable:Set, week, weeks }.
 */
export function evaluateV2Exercise(exercise, last, context = {}) {
  if (!exercise || !last || exercise.phase !== 'main') return null;
  const { dumbbells = [], unavailable = new Set(), week = 1, weeks = 12 } = context;
  // Die letzten beiden Wochen stabilisieren und bilanzieren — keine Steigerung.
  if (week >= weeks - 1) return null;
  const rows = completeRows(exercise, last.sets ?? []);
  if (!rows) return null;

  const base = { exercise_id: exercise.id, name: exercise.name, rule: exercise.rule };
  const target = parseTargetReps(exercise.target_reps);
  const rirOk = last.rir != null && exercise.rir_target && last.rir >= exercise.rir_target[0];
  const allTop = target && rows.every((s) => (Number(s.reps) || 0) >= target.max);

  if (exercise.rule === 'double') {
    if (!allTop || !rirOk) return null;
    const from = Math.min(...rows.map((s) => Number(s.weight_kg) || 0));
    if (!from) return null;
    const to = nextAvailableWeight(exercise, from, dumbbells, unavailable);
    if (to == null) {
      return {
        ...base,
        kind: 'manual',
        apply: false,
        rationale: `Oberes Ende mit ${fmtKg(from)} erreicht — kein schwereres Gewicht vorhanden. Mehr Wiederholungen oder schwierigere Variante selbst festlegen.`,
      };
    }
    return {
      ...base,
      kind: 'weight',
      field: 'default_weight_kg',
      from,
      to,
      unit: 'kg',
      apply: true,
      big_jump: isBig(from, to),
      rationale: `${target.max} Wdh. in allen Sätzen, RIR ${last.rir} — nächstes Gewicht ${fmtKg(to)}${isBig(from, to) ? ' (großer Sprung)' : ''}`,
    };
  }

  if (exercise.rule === 'reps' || exercise.rule === 'assistance') {
    if (!allTop || !rirOk) return null;
    return {
      ...base,
      kind: exercise.rule === 'reps' ? 'harder' : 'less_assistance',
      apply: false,
      rationale:
        exercise.rule === 'reps'
          ? `${target.max} Wdh. in allen Sätzen — schwierigere Variante (z. B. niedrigere Stütze) nach eigener Wahl.`
          : `${target.max} Wdh. in allen Sätzen — weniger Unterstützung (leichteres Band) ausprobieren.`,
    };
  }

  if (exercise.rule === 'hold' || exercise.rule === 'carry') {
    const goal = Number(exercise.target_seconds) || 0;
    const max = exercise.timed?.max_seconds ?? goal;
    if (!goal || !rows.every((s) => (Number(s.duration_s) || 0) >= goal)) return null;
    if (exercise.rule === 'carry') {
      const loads = rows.map((s) => Number(s.load_kg) || 0);
      const planned = exercise.timed?.weight_kg ?? 0;
      if (loads.some((kg) => kg < planned)) return null;
    }
    if (goal < max) {
      const to = Math.min(goal + HOLD_STEP_SECONDS, max);
      return {
        ...base,
        kind: 'duration',
        field: 'target_seconds',
        from: goal,
        to,
        unit: 's',
        apply: true,
        rationale: `Alle Sätze ${goal} s geschafft — ${to} s je Satz${exercise.unilateral ? ' und Seite' : ''}.`,
      };
    }
    if (exercise.rule === 'hold') return null;
    const from = exercise.timed?.weight_kg ?? 0;
    const to = nextAvailableWeight(exercise, from, dumbbells, unavailable);
    if (to == null) return null;
    return {
      ...base,
      kind: 'carry_weight',
      field: 'timed_targets.weight_kg',
      from,
      to,
      unit: 'kg',
      apply: true,
      big_jump: isBig(from, to),
      rationale: `Maximaldauer ${max} s erreicht — nächste Last ${fmtKg(to)} je Hand bestätigen${isBig(from, to) ? ' (großer Sprung)' : ''}.`,
    };
  }

  // power, fixed, interval: Technik bzw. hinterlegte Stufe entscheidet.
  return null;
}

/** Plan mit übernommenen Empfehlungen — neue Revision, Eingabe bleibt unberührt. */
export function applyV2Proposals(plan, proposals) {
  const next = JSON.parse(JSON.stringify(plan));
  const exercises = [
    ...next.days.flatMap((d) => d.exercises),
    ...next.short_day.exercises,
    ...next.alternatives,
  ];
  for (const p of proposals) {
    if (!p.apply) continue;
    if (p.field === 'timed_targets.weight_kg') {
      next.timed_targets[p.exercise_id].weight_kg = p.to;
      continue;
    }
    for (const e of exercises) if (e.id === p.exercise_id) e[p.field] = p.to;
  }
  return next;
}
