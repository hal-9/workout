// Tageswerte: eine Tabelle für Prüfung, Einheiten und Anzeige. `max` ist die
// fachliche Obergrenze gegen Tipp- und Einheitenfehler (g statt mg, kJ statt
// kcal), keine Empfehlung. `above0`: 0 ist kein möglicher Messwert.
export const HEALTH_METRICS = {
  energy_kcal: { label: 'Energie', unit: 'kcal', max: 15000, group: 'nutrition' },
  protein_g: { label: 'Protein', unit: 'g', max: 800, group: 'nutrition' },
  carbs_g: { label: 'Kohlenhydrate', unit: 'g', max: 2000, group: 'nutrition' },
  fat_g: { label: 'Fett', unit: 'g', max: 1000, group: 'nutrition' },
  fiber_g: { label: 'Ballaststoffe', unit: 'g', max: 300, group: 'nutrition' },
  weight_kg: { label: 'Gewicht', unit: 'kg', max: 400, above0: true, group: 'body' },
  waist_cm: { label: 'Taille', unit: 'cm', max: 300, above0: true, group: 'body' },
  steps: { label: 'Schritte', unit: 'Schritte', max: 200000, int: true, group: 'activity' },
  sleep_min: { label: 'Schlaf', unit: 'min', max: 1440, group: 'activity' },
};
export const HEALTH_METRIC_KEYS = Object.keys(HEALTH_METRICS);
export const NUTRITION_KEYS = HEALTH_METRIC_KEYS.filter((k) => HEALTH_METRICS[k].group === 'nutrition');

export function validHealthValue(metric, value) {
  const m = HEALTH_METRICS[metric];
  if (!m || typeof value !== 'number' || !Number.isFinite(value) || value > m.max) return false;
  if (m.int && !Number.isInteger(value)) return false;
  return m.above0 ? value > 0 : value >= 0;
}
