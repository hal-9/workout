import { addDays } from './planCalendar.js';
import { HEALTH_METRICS } from './healthMetrics.js';

// Reine Auswertungen über Tageswerte ({ local_date, metrics, nutrition }).
// Fehlende Tage bleiben Lücken; jede Zahl trägt ihre Stichprobe n.

const MIN_DAYS_TO_COMPARE = 3;
const round = (v, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

/** Messgrößen für Ziele: Tageswerte plus Tests aus dem Messprotokoll. */
export const GOAL_METRICS = {
  ...HEALTH_METRICS,
  pushups: { label: 'Liegestütze frei', unit: 'Wdh.', max: 1000, int: true },
  pullups: { label: 'Klimmzüge', unit: 'Wdh.', max: 500, int: true },
  hang_s: { label: 'Hängezeit', unit: 's', max: 3600, int: true },
  longest_run_min: { label: 'Längster Lauf am Stück', unit: 'min', max: 1440 },
};

export function mean(values) {
  return values.length ? round(values.reduce((a, b) => a + b, 0) / values.length, 2) : null;
}

/** Werte einer Metrik im Fenster. Ernährung zählt nur an bestätigt vollständigen Tagen. */
export function metricValues(days, metric, from, to) {
  const nutrition = HEALTH_METRICS[metric]?.group === 'nutrition';
  return days
    .filter((d) => d.local_date >= from && d.local_date <= to && d.metrics[metric])
    .filter((d) => !nutrition || d.nutrition.status === 'complete')
    .map((d) => d.metrics[metric].value);
}

/** Mittel über sieben lokale Kalendertage bis `date`, mit n. */
export function rollingMean(days, metric, date, windowDays = 7) {
  const values = metricValues(days, metric, addDays(date, 1 - windowDays), date);
  return { mean: mean(values), n: values.length };
}

/** Zwei Fenster vergleichen — erst ab drei Messtagen je Fenster, sonst change null. */
export function compareWindows(current, previous) {
  const comparable = current.n >= MIN_DAYS_TO_COMPARE && previous.n >= MIN_DAYS_TO_COMPARE;
  return { ...current, previous, comparable, change: comparable ? round(current.mean - previous.mean, 2) : null };
}

/** Gewicht: gleitendes Mittel je Messtag und Vergleich mit der Vorwoche. */
export function weightTrend(days, today) {
  const points = days
    .filter((d) => d.metrics.weight_kg && d.local_date <= today)
    .map((d) => ({ date: d.local_date, value: d.metrics.weight_kg.value, ...rollingMean(days, 'weight_kg', d.local_date) }));
  return {
    points,
    ...compareWindows(rollingMean(days, 'weight_kg', today), rollingMean(days, 'weight_kg', addDays(today, -7))),
  };
}

/** Wochenkennzahl: Mittel, n, mögliche Tage und Vergleich zur Vorwoche. */
export function weekMetric(days, metric, monday, lastDay) {
  const current = metricValues(days, metric, monday, lastDay);
  const previous = metricValues(days, metric, addDays(monday, -7), addDays(monday, -1));
  const { mean: value, ...rest } = compareWindows(
    { mean: mean(current), n: current.length },
    { mean: mean(previous), n: previous.length }
  );
  return { value, unit: HEALTH_METRICS[metric].unit, ...rest };
}

/** Ist ein Wert im Ziel? Ohne Ziel null. */
export function goalReached(goal, value) {
  if (!goal || value == null) return null;
  if (goal.direction === 'increase') return value >= goal.target_min;
  if (goal.direction === 'decrease') return value <= goal.target_max;
  return value >= goal.target_min && value <= goal.target_max;
}

/** „3 von 4 erfassten Tagen, 3 offen“ — offene Tage sind nie verfehlt. */
export function goalDays(goal, days, metric, monday, lastDay, possible) {
  if (!goal) return null;
  const values = metricValues(days, metric, monday, lastDay);
  const hit = values.filter((v) => goalReached(goal, v)).length;
  const open = possible - values.length;
  return { hit, recorded: values.length, open, text: `${hit} von ${values.length} erfassten Tagen${open ? `, ${open} offen` : ''}` };
}

/**
 * Weg vom Ausgangswert zum Ziel als Anteil 0…1. Null, wenn Ausgangswert oder
 * Messung fehlen oder der Ausgangswert schon das Ziel war (keine Division durch 0).
 */
export function goalShare(goal, value) {
  if (!goal || value == null || goal.baseline_value == null) return null;
  if (goalReached(goal, value)) return 1;
  const target =
    goal.direction === 'increase' ? goal.target_min
    : goal.direction === 'decrease' ? goal.target_max
    : goal.baseline_value < goal.target_min ? goal.target_min : goal.target_max;
  const distance = target - goal.baseline_value;
  if (distance === 0) return null;
  return Math.min(1, Math.max(0, round((value - goal.baseline_value) / distance, 3)));
}
