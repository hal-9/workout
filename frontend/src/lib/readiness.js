/** Deterministic adaptations based on readiness — no AI. */
export function readinessAdaptations(readiness) {
  if (!readiness) return null;
  const suggestions = [];
  if (readiness.energy <= 2) {
    suggestions.push('Volumen reduzieren oder Deload-Sätze');
  }
  if (readiness.soreness >= 4) {
    suggestions.push('Betroffene Muskelgruppen ausweichen');
  }
  if (readiness.time_available_min && readiness.time_available_min <= 45) {
    suggestions.push('Session verkürzen — Cooldown optional');
  }
  return suggestions.length ? suggestions : null;
}
