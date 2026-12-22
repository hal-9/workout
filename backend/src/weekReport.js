import { addDays, dayNumber, localDateOf, mondayOf, V2_TIMEZONE } from 'shared';
import { isCooldown } from 'shared/exerciseProgress';
import { compareExposures, pickImprovementFacts } from 'shared/progressAnswers';
import { goalDays, goalReached, goalShare, weekMetric, weightTrend } from 'shared/trends';
import { goalOn, listGoals } from './goals.js';
import { readDays } from './health.js';
import { todayLocal } from './planSchedule.js';
import { slotsBetween } from './planV2Sessions.js';
import { activePlan, NOT_LIGHT, parseSnapshot, sessionContents } from './sessionExercises.js';

// Trends (P3.1) und Wochenbericht (P3.3): bei jedem Abruf neu gerechnet.
// Korrekturen, Nachträge und Löschungen wirken damit sofort, ohne Cache.

const sqlToDate = (ts) => localDateOf(new Date(`${ts.replace(' ', 'T')}Z`), V2_TIMEZONE);

/** Beendete Sessions mit lokalem Aktivitätstag im Zeitraum. */
export function sessionsBetween(db, userId, from, to) {
  return db
    .prepare(
      `SELECT * FROM sessions WHERE user_id = ? AND status = 'finished' AND finished_at >= ? AND finished_at < ? ORDER BY finished_at ASC, id ASC`
    )
    .all(userId, `${addDays(from, -1)} 00:00:00`, `${addDays(to, 2)} 00:00:00`)
    .map((s) => ({ ...s, local_date: sqlToDate(s.finished_at) }))
    .filter((s) => s.local_date >= from && s.local_date <= to);
}

/**
 * Arbeitssätze je Übung aus normalen Einheiten, älteste zuerst. Leichte und
 * kurze Einheiten, Aufwärmsätze und verworfene Sessions zählen nicht.
 */
function exposures(db, userId, to) {
  const sessions = db
    .prepare(`SELECT * FROM sessions WHERE user_id = ? AND status = 'finished' AND ${NOT_LIGHT} ORDER BY finished_at ASC, id ASC`)
    .all(userId);
  const sets = db.prepare(
    `SELECT exercise_id, set_number, reps, weight_kg, duration_s, load_kg, band_count, band_kg FROM set_logs
     WHERE session_id = ? AND COALESCE(set_type, 'working') != 'warmup' ORDER BY set_number`
  );
  const byExercise = new Map();
  for (const session of sessions) {
    const date = sqlToDate(session.finished_at);
    if (date > to) continue;
    const { exercises } = sessionContents(db, session);
    for (const [id, rows] of Map.groupBy(sets.all(session.id), (r) => r.exercise_id)) {
      const exercise = exercises.get(id);
      if (!exercise || isCooldown(exercise)) continue;
      if (!byExercise.has(id)) byExercise.set(id, []);
      byExercise.get(id).push({ exercise, date, sets: rows });
    }
  }
  return byExercise;
}

// Gleiche Übung heißt auch gleiche Lastangabe: je Hand ist nicht Gesamtlast.
const sameLoad = (a, b) =>
  (a.exercise.load_unit ?? null) === (b.exercise.load_unit ?? null) &&
  a.sets.every((s, i) => (s.band_kg ?? null) === (b.sets[i]?.band_kg ?? null) && (s.load_kg ?? null) === (b.sets[i]?.load_kg ?? null));

/** Letzte Leistung im Zeitraum gegen die früheste vergleichbare davor (oder darin). */
function strengthFacts(byExercise, from, to, { since = null } = {}) {
  const facts = [];
  for (const [exercise_id, list] of byExercise) {
    const last = list.findLast((e) => e.date >= from && e.date <= to);
    if (!last) continue;
    const before = list.filter((e) => e.date < last.date && (!since || e.date >= since));
    const candidates = since ? before : before.reverse(); // Trend: früheste, Woche: jüngste
    for (const prev of candidates) {
      if (!sameLoad(prev, last)) continue;
      const result = compareExposures(last.exercise, prev.sets, last.sets);
      if (!result || result.kind === 'not_comparable') continue;
      facts.push({ exercise_id, ...result, load_unit: last.exercise.load_unit ?? null, dates: [prev.date, last.date] });
      break;
    }
  }
  return facts;
}

/** Laufen: Zeit am Stück getrennt von der Gesamtdauer mit Gehpausen. */
function runs(db, sessions) {
  const progress = db.prepare('SELECT exercise_id, status, round, segment, elapsed_s FROM interval_progress WHERE session_id = ?');
  const out = [];
  for (const session of sessions) {
    const snapshot = parseSnapshot(session.resolved_json);
    for (const p of progress.all(session.id)) {
      const stage = snapshot?.exercises.find((e) => e.id === p.exercise_id)?.interval_stage;
      if (!stage) continue;
      const rounds = p.status === 'done' ? stage.rounds : p.round - (p.segment === 'work' ? 1 : 0);
      if (rounds < 1) continue;
      const continuous = stage.recovery_seconds === 0 ? rounds * stage.work_seconds : stage.work_seconds;
      out.push({ date: session.local_date, continuous_min: Math.round(continuous / 6) / 10, total_min: Math.round(p.elapsed_s / 6) / 10, complete: p.status === 'done' });
    }
  }
  return out;
}

function longestRun(db, userId, runList, from, to) {
  const measured = db
    .prepare('SELECT local_date AS date, longest_run_min AS continuous_min FROM measurements WHERE user_id = ? AND longest_run_min > 0 AND local_date BETWEEN ? AND ?')
    .all(userId, from, to)
    .map((r) => ({ ...r, source: 'measurement' }));
  const all = [...measured, ...runList.map((r) => ({ ...r, source: 'interval' }))];
  return all.sort((a, b) => b.continuous_min - a.continuous_min || (a.date < b.date ? -1 : 1))[0] ?? null;
}

function planWeek(slots) {
  const due = slots.filter((s) => s.status !== 'paused');
  const done = due.filter((s) => s.status === 'done');
  return {
    planned: due.length,
    done: done.length,
    missed: due.filter((s) => s.status === 'missed').length,
    paused: slots.length - due.length,
    all_paused: slots.length > 0 && due.length === 0,
    modes: { normal: 0, light: 0, short: 0, ...Object.fromEntries([...Map.groupBy(done, (s) => s.mode ?? 'normal')].map(([k, v]) => [k, v.length])) },
  };
}

export function buildWeekReport(db, userId, monday) {
  const today = todayLocal();
  const sunday = addDays(monday, 6);
  const lastDay = sunday < today ? sunday : today;
  const possible = Math.max(0, dayNumber(lastDay) - dayNumber(monday) + 1);
  const days = readDays(db, userId, addDays(monday, -7), sunday);
  const goals = listGoals(db, userId);
  const sessions = sessionsBetween(db, userId, monday, sunday);
  const slots = slotsBetween(db, userId, monday, sunday);
  const runList = runs(db, sessions);

  const metrics = Object.fromEntries(
    ['steps', 'sleep_min', 'protein_g', 'energy_kcal', 'weight_kg'].map((metric) => {
      const goal = goalOn(goals, metric, lastDay);
      return [
        metric,
        {
          ...weekMetric(days, metric, monday, lastDay),
          possible,
          goal: goal ? { ...goal, ...goalDays(goal, days, metric, monday, lastDay, possible) } : null,
        },
      ];
    })
  );
  const recorded = days.filter((d) => d.local_date >= monday && d.local_date <= lastDay);

  return {
    monday,
    sunday,
    // Der Sonntag selbst kann sich noch ändern: endgültig erst ab Montag.
    status: today > sunday ? 'final' : today < monday ? 'upcoming' : 'preliminary',
    // v1-Pläne haben keine festen Termine: dort zählt nur, was trainiert wurde.
    plan: slots.length ? planWeek(slots) : null,
    workouts: sessions.length,
    training_days: new Set(sessions.map((s) => s.local_date)).size,
    strength: pickImprovementFacts(strengthFacts(exposures(db, userId, sunday), monday, sunday), 3),
    endurance: { runs: runList, longest: longestRun(db, userId, runList, monday, lastDay) },
    metrics,
    coverage: {
      possible,
      nutrition_complete: recorded.filter((d) => d.nutrition.status === 'complete').length,
      nutrition_partial: recorded.filter((d) => d.nutrition.status !== 'complete' && (d.metrics.protein_g || d.metrics.energy_kcal)).length,
      steps: recorded.filter((d) => d.metrics.steps).length,
      sleep: recorded.filter((d) => d.metrics.sleep_min).length,
    },
  };
}

export const TREND_RANGES = ['30d', '90d', 'plan'];

function latestMeasurement(db, userId, metric, to) {
  return db
    .prepare(`SELECT local_date AS date, ${metric} AS value FROM measurements WHERE user_id = ? AND ${metric} IS NOT NULL AND local_date <= ? ORDER BY local_date DESC LIMIT 1`)
    .get(userId, to) ?? null;
}

/** Aktueller Stand eines Ziels: Tageswerte aus der gemeinsamen Lesestelle, Tests aus dem Protokoll. */
function currentFor(db, userId, days, metric, today) {
  if (['pushups', 'pullups', 'hang_s', 'longest_run_min'].includes(metric)) return latestMeasurement(db, userId, metric, today);
  if (metric === 'weight_kg') {
    const trend = weightTrend(days, today);
    if (trend.mean != null) return { value: trend.mean, date: today, n: trend.n };
  }
  const day = days.findLast((d) => d.metrics[metric]);
  return day ? { value: day.metrics[metric].value, date: day.local_date } : null;
}

export function buildTrends(db, userId, range) {
  const today = todayLocal();
  const active = activePlan(db, userId);
  let from = addDays(today, range === '90d' ? -89 : -29);
  if (range === 'plan') {
    if (!active) return null;
    from = active.schedule?.start_date ?? sqlToDate(active.created_at);
    if (from > today) from = today;
  }
  const days = readDays(db, userId, addDays(from, -13), today);
  const sessions = sessionsBetween(db, userId, from, today);
  const runList = runs(db, sessions);
  const slots = slotsBetween(db, userId, from, today);
  const waist = days.filter((d) => d.metrics.waist_cm && d.local_date >= from).map((d) => ({ date: d.local_date, value: d.metrics.waist_cm.value }));
  const weeks = [...Map.groupBy(slots, (s) => mondayOf(s.date))].map(([monday, list]) => ({ monday, ...planWeek(list) }));
  const weight = weightTrend(days, today);

  return {
    range,
    from,
    to: today,
    strength: strengthFacts(exposures(db, userId, today), from, today, { since: from }),
    endurance: { runs: runList, longest: longestRun(db, userId, runList, from, today) },
    body: { weight: { ...weight, points: weight.points.filter((p) => p.date >= from) }, waist: { points: waist, latest: waist.at(-1) ?? null, first: waist[0] ?? null } },
    consistency: { weeks, workouts: sessions.length, training_days: new Set(sessions.map((s) => s.local_date)).size },
    goals: listGoals(db, userId)
      .filter((g) => !g.archived_at && g.start_date <= today && (g.end_date == null || g.end_date >= today))
      .map((g) => {
        const current = currentFor(db, userId, days, g.metric, today);
        return { ...g, current, reached: goalReached(g, current?.value), share: goalShare(g, current?.value) };
      }),
  };
}

export { exposures, runs, strengthFacts };
