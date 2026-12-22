import { EQUIPMENT_LABELS } from 'shared/muscles';
import { planEndDate, planSlots, planV2ExerciseEntries, WEEKDAY_KEYS } from 'shared';
// Eigene Datei: planDefaults wird auch von Heute geladen und soll zod nicht mitziehen.

/** „Mo., 28.12.2026“ aus einem reinen Datum (JJJJ-MM-TT), ohne Zeitzonen-Drift. */
export function formatPlanDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('de-DE', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Kompakte Eckdaten eines v2-Plans für Importvorschau und Übersicht. */
export function planV2Summary(plan) {
  const equipment = [...new Set(planV2ExerciseEntries(plan).map(({ exercise }) => exercise.equipment))];
  return {
    name: plan.name,
    start_date: plan.start_date,
    end_date: planEndDate(plan),
    weeks: plan.weeks,
    days: [...plan.days]
      .sort((a, b) => WEEKDAY_KEYS.indexOf(a.weekday) - WEEKDAY_KEYS.indexOf(b.weekday))
      .map((day) => ({ key: day.key, name: day.name, weekday: day.weekday })),
    slots: planSlots(plan).length,
    equipment: equipment.map((key) => EQUIPMENT_LABELS[key] ?? key),
    dumbbells_kg: plan.dumbbells_kg,
  };
}
