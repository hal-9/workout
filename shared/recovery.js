// Erholung (P4.2): freiwilliger Check mit eindeutiger Richtung. Energie und
// Befinden 1 = schlecht … 5 = sehr gut, Muskelkater 1 = keiner … 5 = sehr stark.
// Kein medizinischer Wert, keine Diagnose — nur das Angebot, leichter zu trainieren.

const MIN_NIGHTS = 14;

export function recoveryOffer(readiness) {
  const reasons = [];
  if (readiness?.energy != null && readiness.energy <= 2) reasons.push(`Energie ${readiness.energy} von 5`);
  if (readiness?.soreness != null && readiness.soreness >= 4) reasons.push(`Muskelkater ${readiness.soreness} von 5`);
  return { light: reasons.length > 0, reasons, pain: Boolean(readiness?.pain) };
}

/** Letzte Nacht im eigenen Vergleich (Median) — null ohne genug eigene Nächte. */
export function sleepContext(days, today) {
  const nights = days.filter((d) => d.local_date <= today && d.metrics.sleep_min);
  const last = nights.find((d) => d.local_date === today);
  const before = nights.filter((d) => d !== last).map((d) => d.metrics.sleep_min.value).sort((a, b) => a - b);
  if (!last || before.length < MIN_NIGHTS) return null;
  return { last_min: last.metrics.sleep_min.value, usual_min: before[Math.floor(before.length / 2)], n: before.length };
}
