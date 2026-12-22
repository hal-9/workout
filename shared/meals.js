// Eigene Mahlzeiten vorschlagen (P4.3). Ernährungsform und Ausschlüsse sind
// harte Filter; was die Angaben nicht hergeben, heißt „nicht geprüft“.

export const DIETS = ['vegan', 'vegetarian', 'fish', 'meat'];
const norm = (s) => String(s).trim().toLowerCase();

/** 'ok' | 'unknown' | 'excluded' — vegetarisch erlaubt Eier und Milch, solange sie nicht ausgeschlossen sind. */
export function mealSuitability(meal, prefs) {
  let result = 'ok';
  if (prefs?.diet) {
    if (!meal.diet) result = 'unknown';
    else if (DIETS.indexOf(meal.diet) > DIETS.indexOf(prefs.diet)) return 'excluded';
  }
  const contains = meal.contains?.map(norm) ?? null;
  const freeFrom = new Set((meal.free_from ?? []).map(norm));
  for (const item of (prefs?.excluded ?? []).map(norm)) {
    if (contains?.some((c) => c.includes(item))) return 'excluded';
    if (!contains && !freeFrom.has(item)) result = 'unknown';
  }
  return result;
}

/**
 * Höchstens drei Vorschläge mit Grund. context: { protein_left, energy_left,
 * max_minutes, fresh }. Ohne aktuelle Tageswerte nur passende Favoriten, unsortiert.
 */
export function suggestMeals(meals, prefs, { protein_left = null, energy_left = null, max_minutes = null, fresh = false } = {}) {
  const suitable = meals
    .map((meal) => ({ meal, suitability: mealSuitability(meal, prefs) }))
    .filter((m) => m.suitability !== 'excluded')
    .filter((m) => max_minutes == null || m.meal.prep_minutes == null || m.meal.prep_minutes <= max_minutes);
  const describe = ({ meal, suitability }, reasons) => ({ meal, suitability, reasons });
  if (!fresh) return { mode: 'favorites', suggestions: suitable.slice(0, 3).map((m) => describe(m, [])) };

  const scored = suitable
    .filter((m) => energy_left == null || m.meal.kcal == null || m.meal.kcal <= energy_left)
    .map((m) => ({
      ...m,
      // Wie viel des offenen Proteins deckt die Portion? Mehr als offen zählt nicht extra.
      covered: protein_left > 0 && m.meal.protein_g != null ? Math.min(m.meal.protein_g, protein_left) : 0,
    }))
    .sort(
      (a, b) =>
        (a.suitability === 'unknown') - (b.suitability === 'unknown') ||
        b.covered - a.covered ||
        (a.meal.prep_minutes ?? 999) - (b.meal.prep_minutes ?? 999) ||
        a.meal.id - b.meal.id
    );
  return {
    mode: 'ranked',
    suggestions: scored.slice(0, 3).map((m) => {
      const reasons = [];
      if (m.covered > 0) reasons.push(`${Math.round(m.meal.protein_g)} g Protein, dir fehlen noch ${Math.round(protein_left)} g`);
      if (energy_left != null && m.meal.kcal != null) reasons.push(`${Math.round(m.meal.kcal)} kcal passen in deinen Rahmen`);
      if (m.meal.prep_minutes != null) reasons.push(`${m.meal.prep_minutes} min Zubereitung`);
      return describe(m, reasons);
    }),
  };
}
