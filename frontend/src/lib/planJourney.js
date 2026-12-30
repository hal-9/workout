import { addDays } from 'shared';

/** Fortschritt über den ganzen Plan: jeder erledigte Termin zählt, pausierte fallen aus dem Soll. */
export function planJourney(slots) {
  const due = slots.filter((s) => s.status !== 'paused');
  const done = due.filter((s) => s.status === 'done').length;
  return { done, total: due.length, percent: due.length ? Math.round((done / due.length) * 100) : 0 };
}

export const BASELINE_DAYS = 14;

/**
 * Aktuelles Gewicht und Veränderung seit Planstart. Ausgangswert ist die letzte
 * Messung in den 14 Tagen bis zum Start, sonst die erste danach.
 */
export function weightSinceStart(baselineDays, recentDays, startDate) {
  const weights = (days) =>
    (days ?? []).filter((d) => d.metrics.weight_kg).map((d) => ({ date: d.local_date, kg: d.metrics.weight_kg.value }));
  const latest = weights(recentDays).at(-1) ?? null;
  if (!latest) return null;
  const around = weights(baselineDays).filter((w) => w.date >= addDays(startDate, -BASELINE_DAYS));
  const baseline = around.findLast((w) => w.date <= startDate) ?? around[0] ?? null;
  const change = baseline && baseline.date < latest.date ? Math.round((latest.kg - baseline.kg) * 10) / 10 : null;
  return { ...latest, baseline, change };
}
