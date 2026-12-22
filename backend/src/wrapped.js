import { exerciseZones, ZONE_LABELS } from 'shared/muscles';
import { exerciseMetaForUser, finishedSessions, utcMondayOf } from './sessionExercises.js';
import { mondayOf } from 'shared';
import { exposures, sessionsBetween, strengthFacts } from './weekReport.js';
import { mergeBests, pickRecord, sessionMetrics, sessionTonnage } from 'shared/records';

// Monats-Rückblick (Wrapped): reine Aggregation über finished-Sessions.
// Monatsgrenzen in UTC — dieselbe Konvention wie finished_at und der Baum.

export function monthKey(date = new Date()) {
  return date.toISOString().slice(0, 7);
}

export function previousMonthKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  return monthKey(d);
}

export function isMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const from = `${month}-01 00:00:00`;
  const next = new Date(Date.UTC(y, m, 1)); // m ist 1-basiert → nächster Monat
  const to = `${next.toISOString().slice(0, 10)} 00:00:00`;
  return { from, to };
}

export function buildWrappedForUser(db, userId, month) {
  const meta = exerciseMetaForUser(db, userId);
  const { from, to } = monthRange(month);
  const all = finishedSessions(db, userId);

  let tonnage = 0;
  let tonnagePrev = 0;
  let workouts = 0;
  const weekSet = new Set();
  const zoneSets = new Map();
  const bests = new Map();
  let topPr = null;

  const prevMonth = previousMonthKey(new Date(`${month}-15T00:00:00Z`));
  const prevRange = monthRange(prevMonth);

  // Ein chronologischer Durchlauf: Bestwerte wachsen mit, PRs zählen nur im Zielmonat.
  for (const session of all) {
    const inMonth = session.finished_at >= from && session.finished_at < to;
    const inPrev = session.finished_at >= prevRange.from && session.finished_at < prevRange.to;
    if (inMonth) {
      workouts += 1;
      weekSet.add(utcMondayOf(session.finished_at));
    }
    for (const [exerciseId, sets] of session.setsByExercise) {
      const exercise = meta.get(exerciseId);
      if (!exercise) continue;
      const exerciseTonnage = sessionTonnage(exercise, sets);
      if (inMonth) tonnage += exerciseTonnage;
      if (inPrev) tonnagePrev += exerciseTonnage;

      const metrics = sessionMetrics(exercise, sets);
      const previous = bests.get(exerciseId);
      if (inMonth && previous) {
        const record = pickRecord(exercise, metrics, previous);
        if (record && record.previous > 0) {
          const gain = (record.value - record.previous) / record.previous;
          if (!topPr || gain > topPr.gain) {
            topPr = { name: exercise.name, kind: record.kind, unit: record.unit, value: record.value, previous: record.previous, gain };
          }
        }
      }
      bests.set(exerciseId, mergeBests(previous, metrics));

      if (inMonth) {
        for (const zone of exerciseZones(exercise).primary) {
          zoneSets.set(zone, (zoneSets.get(zone) ?? 0) + sets.length);
        }
      }
    }
  }

  let topZone = null;
  for (const [zone, sets] of zoneSets) {
    if (!topZone || sets > topZone.sets) topZone = { zone, label: ZONE_LABELS[zone] ?? zone, sets };
  }

  return {
    month,
    workouts,
    weeks_grown: weekSet.size,
    tonnage_kg: Math.round(tonnage),
    tonnage_prev_kg: Math.round(tonnagePrev),
    top_pr: topPr ? { name: topPr.name, kind: topPr.kind, unit: topPr.unit, value: topPr.value, previous: topPr.previous } : null,
    top_zone: topZone,
  };
}

export function isYearKey(value) {
  return typeof value === 'string' && /^20\d{2}$/.test(value);
}

/**
 * Jahresrückblick: nur Belegtes. Fehlt eine Angabe, fehlt das Feld — keine
 * Hochrechnung. Jahresgrenzen folgen dem lokalen Trainingstag.
 */
export function buildYearForUser(db, userId, year) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const sessions = sessionsBetween(db, userId, from, to);
  const base = { year, workouts: sessions.length };
  if (!sessions.length) return base;

  const minutes = db.prepare(
    `SELECT (julianday(s.finished_at) - julianday(MIN(sl.created_at))) * 1440 AS minutes, SUM(sl.distance_m) AS distance
     FROM sessions s JOIN set_logs sl ON sl.session_id = s.id WHERE s.id = ?`
  );
  const interval = db.prepare('SELECT SUM(distance_m) AS distance FROM interval_progress WHERE session_id = ?');
  let total = 0;
  let distance = 0;
  for (const s of sessions) {
    const row = minutes.get(s.id);
    // Nachträglich synchronisierte oder vergessene Einheiten haben keine glaubhafte Dauer.
    if (row.minutes >= 5 && row.minutes <= 300) total += row.minutes;
    // Dieselbe Strecke kann am Satz und am Intervall stehen: nie beides addieren.
    distance += Math.max(row.distance ?? 0, interval.get(s.id).distance ?? 0);
  }

  const meta = exerciseMetaForUser(db, userId);
  const ids = new Set(sessions.map((s) => s.id));
  const bests = new Map();
  let records = 0;
  let tonnage = 0;
  for (const session of finishedSessions(db, userId)) {
    for (const [exerciseId, sets] of session.setsByExercise) {
      const exercise = meta.get(exerciseId);
      if (!exercise) continue;
      const metrics = sessionMetrics(exercise, sets);
      const previous = bests.get(exerciseId);
      if (ids.has(session.session_id)) {
        tonnage += sessionTonnage(exercise, sets);
        if (previous && pickRecord(exercise, metrics, previous)) records += 1;
      }
      bests.set(exerciseId, mergeBests(previous, metrics));
    }
  }
  const improved = strengthFacts(exposures(db, userId, to), from, to, { since: from }).filter((f) => f.kind !== 'held');
  return {
    ...base,
    active_weeks: new Set(sessions.map((s) => mondayOf(s.local_date))).size,
    ...(total > 0 && { minutes: Math.round(total) }),
    ...(records > 0 && { records }),
    ...(tonnage > 0 && { tonnage_kg: Math.round(tonnage) }),
    ...(distance > 0 && { distance_m: distance }),
    ...(improved.length > 0 && { first_last: improved.slice(0, 3).map(({ text, dates }) => ({ text, dates })) }),
  };
}

export function wrappedStatus(db, userId, now = new Date()) {
  const month = previousMonthKey(now);
  const { from, to } = monthRange(month);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM sessions
       WHERE user_id = ? AND status = 'finished' AND finished_at >= ? AND finished_at < ?`
    )
    .get(userId, from, to);
  const seen = db
    .prepare('SELECT 1 FROM wrapped_seen WHERE user_id = ? AND month = ?')
    .get(userId, month);
  return { month, available: row.n > 0, seen: Boolean(seen) };
}

export function markWrappedSeen(db, userId, month) {
  db.prepare(
    'INSERT INTO wrapped_seen (user_id, month) VALUES (?, ?) ON CONFLICT (user_id, month) DO NOTHING'
  ).run(userId, month);
}
