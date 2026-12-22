import { z } from 'zod';
import { addDays, isIsoDate } from 'shared';
import { GOAL_METRICS } from 'shared/trends';

// Persönliche Ziele: unabhängig vom Plan, freiwillig, ohne Vorgaben der App.
const isoDate = z.string().refine(isIsoDate, 'Kein gültiges Datum');

export const goalSchema = z
  .object({
    metric: z.enum(Object.keys(GOAL_METRICS)),
    direction: z.enum(['increase', 'decrease', 'range']),
    target_min: z.number().finite().min(0).nullable().optional(),
    target_max: z.number().finite().min(0).nullable().optional(),
    baseline_value: z.number().finite().min(0).nullable().optional(),
    baseline_date: isoDate.nullable().optional(),
    start_date: isoDate,
    end_date: isoDate.nullable().optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    const { max } = GOAL_METRICS[g.metric] ?? {};
    for (const key of ['target_min', 'target_max', 'baseline_value']) if (g[key] != null && g[key] > max) issue(key, `Höchstens ${max}`);
    if (g.direction !== 'decrease' && g.target_min == null) issue('target_min', 'Zielwert fehlt');
    if (g.direction !== 'increase' && g.target_max == null) issue('target_max', 'Zielwert fehlt');
    if (g.direction === 'range' && g.target_min != null && g.target_max != null && g.target_min >= g.target_max) {
      issue('target_max', 'Obergrenze muss über der Untergrenze liegen');
    }
    if ((g.baseline_value == null) !== (g.baseline_date == null)) issue('baseline_date', 'Ausgangswert braucht ein Datum');
    if (g.end_date && g.end_date < g.start_date) issue('end_date', 'Ende liegt vor dem Start');
  });

const COLUMNS =
  'id, metric, direction, target_min, target_max, unit, baseline_value, baseline_date, start_date, end_date, archived_at';

export function listGoals(db, userId) {
  return db.prepare(`SELECT ${COLUMNS} FROM goals WHERE user_id = ? ORDER BY metric, start_date, id`).all(userId);
}

/** Ziel einer Metrik, das an einem Datum galt. */
export function goalOn(goals, metric, date) {
  return goals.findLast((g) => g.metric === metric && g.start_date <= date && (g.end_date == null || g.end_date >= date)) ?? null;
}

/**
 * Neues Ziel ab start_date. Ein laufendes endet am Vortag, eines vom selben Tag
 * wird ersetzt; ein später begonnenes bleibt und begrenzt das neue.
 */
export function saveGoal(db, userId, goal) {
  return db.transaction(() => {
    db.prepare('DELETE FROM goals WHERE user_id = ? AND metric = ? AND start_date = ?').run(userId, goal.metric, goal.start_date);
    db.prepare(
      `UPDATE goals SET end_date = ? WHERE user_id = ? AND metric = ? AND start_date < ? AND (end_date IS NULL OR end_date >= ?)`
    ).run(addDays(goal.start_date, -1), userId, goal.metric, goal.start_date, goal.start_date);
    const later = db
      .prepare('SELECT MIN(start_date) AS start_date FROM goals WHERE user_id = ? AND metric = ? AND start_date > ?')
      .get(userId, goal.metric, goal.start_date).start_date;
    const limit = later && addDays(later, -1);
    const endDate = limit && (!goal.end_date || goal.end_date > limit) ? limit : goal.end_date ?? null;
    db.prepare(
      `INSERT INTO goals (user_id, metric, direction, target_min, target_max, unit, baseline_value, baseline_date, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      goal.metric,
      goal.direction,
      goal.direction === 'decrease' ? null : goal.target_min,
      goal.direction === 'increase' ? null : goal.target_max,
      GOAL_METRICS[goal.metric].unit,
      goal.baseline_value ?? null,
      goal.baseline_date ?? null,
      goal.start_date,
      endDate
    );
    return listGoals(db, userId);
  })();
}

/** Archivieren: gilt ab heute nicht mehr, bleibt für frühere Wochen lesbar. */
export function archiveGoal(db, userId, id, today) {
  return db
    .prepare(
      `UPDATE goals SET archived_at = datetime('now'), end_date = MIN(COALESCE(end_date, ?), ?) WHERE id = ? AND user_id = ? AND archived_at IS NULL`
    )
    .run(addDays(today, -1), addDays(today, -1), id, userId).changes;
}
