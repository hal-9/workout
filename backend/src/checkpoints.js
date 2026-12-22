import { z } from 'zod';
import { addDays, checkpointDates, isIsoDate } from 'shared';
import { measurementSchema } from './routes/measurements.js';
import { saveMeasurement } from './measurementStore.js';
import { todayLocal } from './planSchedule.js';
import { activePlan } from './sessionExercises.js';

// Checkpoints (P3.2): freiwillige Tests an festen Wochen. Jeder Messwert liegt
// genau einmal in measurements; der Checkpoint merkt sich Datum und Metrik.

export const CHECKPOINT_TESTS = ['pushups', 'pullups', 'hang_s', 'longest_run_min', 'waist_cm'];

export const checkpointSchema = z
  .object({
    status: z.enum(['draft', 'skipped', 'done']),
    measured_on: z.string().refine(isIsoDate, 'Kein gültiges Datum').optional(),
    measurements: measurementSchema.pick(Object.fromEntries(CHECKPOINT_TESTS.map((k) => [k, true]))).strict().optional(),
    skipped: z.array(z.enum(CHECKPOINT_TESTS)).max(CHECKPOINT_TESTS.length).optional(),
    answers: z
      .object({
        time: z.enum(['passt', 'knapp', 'zu_viel']).nullable().optional(),
        wellbeing: z.number().int().min(1).max(5).nullable().optional(),
        preferences: z.string().trim().max(500).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function rowsFor(db, userId, group) {
  return db
    .prepare('SELECT * FROM plan_checkpoints WHERE user_id = ? AND revision_group = ? ORDER BY week')
    .all(userId, group)
    .map((r) => ({
      week: r.week,
      status: r.status,
      measured_on: r.measured_on,
      tests: JSON.parse(r.tests_json),
      skipped: JSON.parse(r.skipped_json),
      answers: JSON.parse(r.answers_json),
      updated_at: r.updated_at,
    }));
}

const valueOn = (db, userId, date, metric) =>
  db.prepare(`SELECT ${metric} AS value FROM measurements WHERE user_id = ? AND local_date = ?`).get(userId, date)?.value ?? null;

/** Alle Checkpoints des aktiven Plans mit Werten und Vergleich zum vorigen (oder Ausgangswert). */
export function checkpointView(db, userId) {
  const active = activePlan(db, userId);
  if (!active?.schedule) return null;
  const group = active.schedule.revision_group;
  const today = todayLocal(active.schedule.timezone);
  const rows = new Map(rowsFor(db, userId, group).map((r) => [r.week, r]));
  const planned = checkpointDates(active.plan);
  // Eine geänderte Revision kann Wochen streichen: begonnene bleiben sichtbar.
  const extra = [...rows.keys()]
    .filter((week) => !planned.some((c) => c.week === week))
    .map((week) => ({ week, date: addDays(active.plan.start_date, week * 7 - 1), planned: false }));

  const baseline = (metric, before) =>
    db
      .prepare(`SELECT local_date AS date, ${metric} AS value FROM measurements WHERE user_id = ? AND ${metric} IS NOT NULL AND local_date < ? ORDER BY local_date ASC LIMIT 1`)
      .get(userId, before) ?? null;

  const history = [];
  const checkpoints = [...planned.map((c) => ({ ...c, planned: true })), ...extra]
    .sort((a, b) => a.week - b.week)
    .map((c) => {
      const row = rows.get(c.week);
      const opens = addDays(c.date, -6);
      const status = row?.status ?? (today < opens ? 'upcoming' : today <= c.date ? 'open' : 'missed');
      const measuredOn = row?.measured_on ?? null;
      const tests = CHECKPOINT_TESTS.map((metric) => {
        const value = measuredOn && row.tests.includes(metric) ? valueOn(db, userId, measuredOn, metric) : null;
        const previous = history.findLast((h) => h.metric === metric);
        const reference = previous ?? baseline(metric, measuredOn ?? c.date);
        return {
          metric,
          value,
          skipped: row?.skipped.includes(metric) ?? false,
          compare: reference ? { value: reference.value, date: reference.date, change: value == null ? null : Math.round((value - reference.value) * 10) / 10 } : null,
        };
      });
      if (row?.status === 'done') {
        for (const t of tests) if (t.value != null) history.push({ metric: t.metric, value: t.value, date: measuredOn });
      }
      return { ...c, opens, status, measured_on: measuredOn, tests, answers: row?.answers ?? {}, final: c.week === active.plan.weeks };
    });
  return { revision_group: group, weeks: active.plan.weeks, today, checkpoints };
}

export function saveCheckpoint(db, userId, week, input) {
  const view = checkpointView(db, userId);
  const checkpoint = view?.checkpoints.find((c) => c.week === week);
  if (!checkpoint) return { status: 404, body: { error: 'no checkpoint in this week' } };
  if (checkpoint.status === 'upcoming') return { status: 409, body: { error: 'checkpoint not open', opens: checkpoint.opens } };
  const measuredOn = input.measured_on ?? checkpoint.measured_on ?? view.today;
  if (measuredOn > view.today) {
    return { status: 422, body: { error: 'validation failed', details: [{ path: ['measured_on'], message: 'Liegt in der Zukunft' }] } };
  }
  const before = rowsFor(db, userId, view.revision_group).find((r) => r.week === week);
  const sent = Object.entries(input.measurements ?? {}).filter(([, v]) => v !== undefined);

  db.transaction(() => {
    const tests = new Set(before?.tests ?? []);
    const values = Object.fromEntries(sent);
    // Datum korrigiert: die Werte ziehen um, statt am alten Tag stehen zu bleiben.
    if (before?.measured_on && before.measured_on !== measuredOn) {
      for (const metric of tests) {
        values[metric] ??= valueOn(db, userId, before.measured_on, metric);
        saveMeasurement(db, userId, before.measured_on, { [metric]: null });
      }
    }
    if (Object.keys(values).length) saveMeasurement(db, userId, measuredOn, values);
    for (const [metric, value] of Object.entries(values)) value == null ? tests.delete(metric) : tests.add(metric);
    db.prepare(
      `INSERT INTO plan_checkpoints (user_id, revision_group, week, status, measured_on, tests_json, skipped_json, answers_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, revision_group, week) DO UPDATE SET
         status = excluded.status, measured_on = excluded.measured_on, tests_json = excluded.tests_json,
         skipped_json = excluded.skipped_json, answers_json = excluded.answers_json, updated_at = datetime('now')`
    ).run(
      userId,
      view.revision_group,
      week,
      input.status,
      tests.size ? measuredOn : null,
      JSON.stringify([...tests]),
      JSON.stringify((input.skipped ?? before?.skipped ?? []).filter((m) => !tests.has(m))),
      JSON.stringify({ ...before?.answers, ...input.answers })
    );
  })();
  return { status: 200, body: checkpointView(db, userId) };
}
