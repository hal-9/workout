import { NUTRITION_KEYS } from 'shared/healthMetrics';
import { addDays, localDateOf } from 'shared';

// Referenz für alles, was Tageswerte schickt (Kurzbefehl, später eine native
// App): aus Rohproben wird genau der Vertrag von POST /api/health/import.
// Eine Probe: { type, start, end?, value?, source?, aggregated?, stage? }.

const ASLEEP = new Set(['asleep', 'core', 'deep', 'rem']); // nicht: inBed, awake
const NIGHT_GAP_MS = 3 * 3600 * 1000; // längere Lücke = eigener Schlaf (Mittagsschlaf)
const round = (n) => Math.round(n * 10) / 10;

/** Überlappende Phasen verschmelzen; Minuten zählen zum Datum des Aufwachens. */
function sleepByWakeDate(samples, localDate) {
  const parts = samples
    .filter((s) => s.type === 'sleep' && ASLEEP.has(s.stage))
    .map((s) => [Date.parse(s.start), Date.parse(s.end)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const blocks = [];
  for (const [start, end] of parts) {
    const last = blocks.at(-1);
    if (!last || start - last.end > NIGHT_GAP_MS) blocks.push({ end, ms: end - start });
    else {
      last.ms += Math.max(0, end - Math.max(start, last.end));
      last.end = Math.max(last.end, end);
    }
  }
  const byDate = new Map();
  for (const b of blocks) byDate.set(localDate(b.end), (byDate.get(localDate(b.end)) ?? 0) + b.ms);
  return byDate;
}

/**
 * Heute und die drei Tage davor nach lokalen Tagesgrenzen. Ohne eindeutige
 * Quelle, ohne Aggregat oder ohne Berechtigung (keine Probe) fehlt der Wert —
 * er wird nie 0. `null`, wenn es nichts zu senden gibt.
 */
export function buildHealthPayload({ samples, now, timezone, nutritionSource, metrics }) {
  const at = (t) => localDateOf(new Date(t), timezone);
  const today = at(now);
  const dates = [-3, -2, -1, 0].map((n) => addDays(today, n));
  const values = new Map(dates.map((d) => [d, {}]));
  const wanted = (metric) => !metrics || metrics.includes(metric);

  for (const s of [...samples].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const day = values.get(at(s.start));
    if (!day || !wanted(s.type)) continue;
    if (NUTRITION_KEYS.includes(s.type)) {
      if (nutritionSource && s.source === nutritionSource) day[s.type] = (day[s.type] ?? 0) + s.value;
    } else if (s.type === 'weight_kg') day.weight_kg = s.value; // letzter Wert des Tages
    else if (s.type === 'steps' && s.aggregated) day.steps = Math.round(s.value); // nie Rohsummen mehrerer Geräte
  }
  if (wanted('sleep_min')) {
    for (const [date, ms] of sleepByWakeDate(samples, at)) {
      if (values.has(date)) values.get(date).sleep_min = Math.round(ms / 60000);
    }
  }
  const days = [...values]
    .filter(([, v]) => Object.keys(v).length)
    .map(([local_date, v]) => ({
      local_date,
      nutrition_status: 'unknown', // „vollständig“ kann nur der Mensch sagen
      values: Object.fromEntries(Object.entries(v).map(([k, n]) => [k, round(n)])),
    }));
  if (!days.length) return null;
  return { schema_version: 1, source: 'apple_health', timezone, observed_at: new Date(now).toISOString(), days };
}
