// Fortschritt für v2-Pläne: Checkpoints, Messprotokoll, Schritt-Begleitziele.
// Datumswerte sind lokale Kalendertage 'YYYY-MM-DD' (String-Vergleich ist chronologisch).

/** Standard: 6500/7000/7500/8000 je zwei Wochen, danach 8000–10000. */
export const DEFAULT_STEP_GOALS = {
  steps: { weekly: [6500, 6500, 7000, 7000, 7500, 7500, 8000, 8000], after: [8000, 10000] },
};

/** Schrittziel der Planwoche: { min, max } oder null (aus, keine Woche, nichts hinterlegt). */
export function stepGoalForWeek(goals, week) {
  const steps = goals?.steps;
  if (!steps || !week || week < 1) return null;
  const weekly = steps.weekly ?? [];
  if (week <= weekly.length) return { min: weekly[week - 1], max: weekly[week - 1] };
  return steps.after ? { min: steps.after[0], max: steps.after[1] } : null;
}

const deInt = (n) => n.toLocaleString('de-DE');
export function formatStepGoal(goal) {
  if (!goal) return null;
  return goal.min === goal.max ? deInt(goal.min) : `${deInt(goal.min)}–${deInt(goal.max)}`;
}

/** 'YYYY-MM-DD' → '24.01.' bzw. mit Jahr '21.03.2027'. */
export function formatDayKey(key, withYear = false) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return '';
  const [y, m, d] = key.split('-');
  return withYear ? `${d}.${m}.${y}` : `${d}.${m}.`;
}

export function weekdayShort(key) {
  return new Date(`${key}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '');
}

function shiftKey(key, days) {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Erster Checkpoint ab heute (inklusive) oder null, wenn alle vorbei sind. */
export function nextCheckpoint(checkpoints, today) {
  return (checkpoints ?? []).find((c) => c.date >= today) ?? null;
}

/** Messwerte anbieten: in einer Checkpoint-Woche (sechs Tage davor bis zum Tag selbst). */
export function isCheckpointWeek(checkpoints, today) {
  return (checkpoints ?? []).some((c) => today <= c.date && today >= shiftKey(c.date, -6));
}

export const MEASUREMENT_FIELDS = [
  { key: 'weight_kg', label: 'Gewicht', unit: 'kg', max: 400 },
  { key: 'waist_cm', label: 'Taille', unit: 'cm', max: 300 },
  { key: 'pushups', label: 'Liegestütze frei', unit: 'Wdh.', int: true, max: 1000 },
  { key: 'pullups', label: 'Klimmzüge', unit: 'Wdh.', int: true, max: 500 },
  { key: 'hang_s', label: 'Hängezeit', unit: 's', int: true, max: 3600 },
  { key: 'squats', label: 'Kniebeugen', unit: 'Wdh.', int: true, max: 2000 },
  { key: 'longest_run_min', label: 'Längster Lauf am Stück', unit: 'min', max: 1440 },
  { key: 'vo2max', label: 'VO₂max (Schätzung)', unit: '', max: 100 },
  { key: 'steps', label: 'Schritte', unit: '', int: true, max: 200000 },
  { key: 'recovery', label: 'Erholung', unit: '1–10', int: true, min: 1, max: 10 },
];

/**
 * Eingabe → Wert. Leer = null (unbekannt), "0" = 0, Komma als Dezimaltrenner.
 * Ungültig (keine Zahl, außerhalb des Bereichs, Komma bei ganzzahligem Feld) → undefined.
 */
export function parseMeasurementValue(text, field) {
  const raw = String(text ?? '').trim();
  if (raw === '') return null;
  if (!/^\d+([.,]\d+)?$/.test(raw)) return undefined;
  const value = Number(raw.replace(',', '.'));
  if (field?.int && !Number.isInteger(value)) return undefined;
  if (value < (field?.min ?? 0) || value > (field?.max ?? Infinity)) return undefined;
  return value;
}

/** Wert → Eingabetext (null → leer, 0 bleibt "0"). */
export function measurementText(value) {
  return value == null ? '' : String(value).replace('.', ',');
}

/**
 * Teil-Body für PUT /measurements/:date: nur geänderte Felder, leer löscht (null).
 * { body } oder { invalid: [keys] }.
 */
export function measurementPatch(texts, existing) {
  const body = {};
  const invalid = [];
  for (const field of MEASUREMENT_FIELDS) {
    const value = parseMeasurementValue(texts[field.key], field);
    if (value === undefined) invalid.push(field.key);
    else if (value !== (existing?.[field.key] ?? null)) body[field.key] = value;
  }
  return invalid.length ? { invalid } : { body };
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function weightsBetween(measurements, from, to) {
  return (measurements ?? [])
    .filter((m) => m.weight_kg != null && m.local_date >= from && m.local_date <= to)
    .map((m) => m.weight_kg);
}

/** 7-Tage-Gewichtsmittel bis heute und das der sieben Tage davor (für den Trend). */
export function weightMean7(measurements, today) {
  const current = weightsBetween(measurements, shiftKey(today, -6), today);
  const previous = weightsBetween(measurements, shiftKey(today, -13), shiftKey(today, -7));
  return { mean: mean(current), count: current.length, previous: mean(previous) };
}

/** Letzter bekannter Wert je Feld: { key: { value, local_date } }. 0 zählt als Wert. */
export function latestValues(measurements) {
  const sorted = [...(measurements ?? [])].sort((a, b) => (a.local_date < b.local_date ? 1 : -1));
  const latest = {};
  for (const m of sorted) {
    for (const field of MEASUREMENT_FIELDS) {
      if (latest[field.key] === undefined && m[field.key] != null) {
        latest[field.key] = { value: m[field.key], local_date: m.local_date };
      }
    }
  }
  return latest;
}
