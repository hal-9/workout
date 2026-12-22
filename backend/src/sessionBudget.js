import crypto from 'node:crypto';
import { z } from 'zod';
import { allPlanExercises } from 'shared/exerciseProgress';
import { BUDGET_STEPS, PRIORITIES, estimateMinutes, fitSession, prioritiesFor } from 'shared/sessionFit';
import { activePlan, parseAdaptations, parseSnapshot } from './sessionExercises.js';
import { intervalProgressFor, previewSnapshot, startSchema } from './planV2Sessions.js';

// Zeitbudget (P4.1): dieselbe Einheit, weniger Zeit. Plan und Snapshot bleiben
// stehen; die Kürzung liegt in adaptations_json.budget und ist rücknehmbar.

export const budgetSchema = z.number().int().refine((n) => BUDGET_STEPS.includes(n), 'Unbekanntes Zeitbudget').nullable();

export const previewSchema = z.union([
  z.object({ session_id: z.number().int().positive(), budget: budgetSchema }).strict(),
  startSchema.omit({ client_request_id: true }).extend({ budget: budgetSchema }).strict(),
]);

export const applySchema = z.object({ budget: budgetSchema, version: z.string().max(64) }).strict();

export const prioritySchema = z
  .object({ priorities: z.record(z.string().max(100), z.enum(PRIORITIES).nullable()).refine((o) => Object.keys(o).length <= 400) })
  .strict();

export function priorities(db, userId, revisionGroup) {
  return Object.fromEntries(
    db
      .prepare('SELECT slot_id, priority FROM exercise_priorities WHERE user_id = ? AND revision_group = ?')
      .all(userId, revisionGroup)
      .map((r) => [r.slot_id, r.priority])
  );
}

/** Prioritäten je Slot des aktiven v2-Plans: eigene Angabe und Vorbelegung. */
export function priorityView(db, userId) {
  const active = activePlan(db, userId);
  if (!active?.schedule) return null;
  const own = priorities(db, userId, active.schedule.revision_group);
  return {
    revision_group: active.schedule.revision_group,
    own,
    effective: Object.assign({}, ...active.plan.days.map((d) => prioritiesFor(d.exercises, own))),
  };
}

export function savePriorities(db, userId, changes) {
  const active = activePlan(db, userId);
  if (!active?.schedule) return { status: 409, body: { error: 'no active plan' } };
  const known = new Set(allPlanExercises(active.plan).map((e) => e.id));
  const unknown = Object.keys(changes).filter((id) => !known.has(id));
  if (unknown.length) return { status: 422, body: { error: 'unknown slot_id', details: unknown } };
  const group = active.schedule.revision_group;
  db.transaction(() => {
    for (const [slot, priority] of Object.entries(changes)) {
      if (priority == null) {
        db.prepare('DELETE FROM exercise_priorities WHERE user_id = ? AND revision_group = ? AND slot_id = ?').run(userId, group, slot);
      } else {
        db.prepare(
          `INSERT INTO exercise_priorities (user_id, revision_group, slot_id, priority) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id, revision_group, slot_id) DO UPDATE SET priority = excluded.priority, updated_at = datetime('now')`
        ).run(userId, group, slot, priority);
      }
    }
  })();
  return { status: 200, body: priorityView(db, userId) };
}

const median = (values) => {
  const v = [...values].sort((a, b) => a - b);
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};

/**
 * Median der Trainingsdauer je Tag und Modus ab drei vergleichbaren Einheiten:
 * erster geloggter Satz bis Abschluss, ohne gekürzte Einheiten und ohne Werte,
 * die nur ein nachträglicher Sync erzeugt.
 */
export function medianDurations(db, userId, revisionGroup) {
  const rows = db
    .prepare(
      `SELECT s.day_key, s.mode, (julianday(s.finished_at) - julianday(MIN(sl.created_at))) * 1440 AS minutes
       FROM sessions s JOIN set_logs sl ON sl.session_id = s.id
       WHERE s.user_id = ? AND s.revision_group = ? AND s.status = 'finished'
         AND json_extract(s.adaptations_json, '$.budget') IS NULL
       GROUP BY s.id HAVING minutes BETWEEN 10 AND 240`
    )
    .all(userId, revisionGroup);
  const groups = Map.groupBy(rows, (r) => `${r.day_key}|${r.mode}`);
  return Object.fromEntries(
    [...groups].filter(([, g]) => g.length >= 3).map(([key, g]) => [key, Math.round(median(g.map((r) => r.minutes)))])
  );
}

function completedRows(db, session) {
  const sessionId = session.id;
  const rows = db
    .prepare('SELECT exercise_id, MAX(set_number) AS n FROM set_logs WHERE session_id = ? GROUP BY exercise_id')
    .all(sessionId);
  const completed = Object.fromEntries(rows.map((r) => [r.exercise_id, r.n]));
  // Getauschte Übung: ihre Sätze schützen den Platz des Originals.
  for (const r of parseAdaptations(session.adaptations_json)?.replaced ?? []) {
    if (completed[r.exercise?.id]) completed[r.original_id] = Math.max(completed[r.original_id] ?? 0, completed[r.exercise.id]);
  }
  // Begonnenes Intervall ohne Satz: geschützt.
  for (const p of intervalProgressFor(db, sessionId)) completed[p.exercise_id] ??= 1;
  return completed;
}

/** Stand der Einheit als kurzer Fingerabdruck: ändert sich mit jedem Satz, Tausch oder Modus. */
function sessionVersion(session, completed) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([session.id, session.status, session.resolved_json, session.adaptations_json, Object.entries(completed).sort()]))
    .digest('hex')
    .slice(0, 16);
}

function describe(fit, snapshot, completed, version) {
  return {
    version,
    mode: snapshot.mode,
    budget: fit.budget,
    fits: fit.fits,
    min_minutes: fit.min_minutes,
    estimate: fit.estimate,
    original: estimateMinutes({ full: snapshot.exercises, completed, minutes: snapshot.mode === 'light' ? null : snapshot.day.minutes }),
    exercises: fit.exercises.map((e) => ({ id: e.id, name: e.name, sets: e.sets })),
    removed: fit.removed,
    reduced: fit.reduced,
    // Zu wenig Zeit für den Rest: vor dem Start gibt es dafür das Kurzprogramm.
    alternative: fit.fits ? null : Object.keys(completed).length ? 'finish_early' : 'short',
  };
}

/** Kürzung für adaptations_json — oder null für das Original. */
function toAdaptation(fit) {
  if (fit.budget == null) return null;
  return {
    minutes: fit.budget,
    removed: fit.removed.map((r) => r.exercise_id),
    sets: Object.fromEntries(fit.reduced.map((r) => [r.exercise_id, r.to])),
    reasons: Object.fromEntries([...fit.removed, ...fit.reduced].map((r) => [r.exercise_id, r.reason])),
  };
}

function fitRunning(db, session, budget) {
  const snapshot = parseSnapshot(session.resolved_json);
  const completed = completedRows(db, session);
  const own = priorities(db, session.user_id, session.revision_group);
  const medians = medianDurations(db, session.user_id, session.revision_group);
  const fit = fitSession(snapshot, budget, completed, own, { median: medians[`${session.day_key}|${snapshot.mode}`] });
  return { fit, view: describe(fit, snapshot, completed, sessionVersion(session, completed)) };
}

/** Vor dem Start: 20 Minuten nehmen das hinterlegte Kurzprogramm statt zu kürzen. */
export function fitStart(db, userId, input) {
  const { budget, ...start } = input;
  const mode = budget === 20 ? 'short' : start.mode;
  const base = previewSnapshot(db, userId, { ...start, mode });
  if (base.status !== 200) return base;
  const { snapshot, revisionGroup } = base;
  const medians = medianDurations(db, userId, revisionGroup);
  const fit = fitSession(snapshot, mode === 'short' ? null : budget, {}, priorities(db, userId, revisionGroup), {
    median: medians[`${start.day_key}|${mode}`],
  });
  return { status: 200, mode, adaptation: toAdaptation(fit), body: { ...describe(fit, snapshot, {}, String(snapshot.plan_id)), budget } };
}

export function previewBudget(db, userId, input) {
  if (!input.session_id) {
    const result = fitStart(db, userId, input);
    return { status: result.status, body: result.body };
  }
  const session = db.prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?').get(input.session_id, userId);
  if (!session) return { status: 404, body: { error: 'not found' } };
  if (session.status !== 'active') return { status: 409, body: { error: 'session finished' } };
  if (!session.resolved_json) return { status: 409, body: { error: 'not a v2 session' } };
  return { status: 200, body: fitRunning(db, session, input.budget).view };
}

/** Bestätigen: neu rechnen. Hat sich die Einheit seit der Vorschau geändert, 409 mit neuer Vorschau. */
export function applyBudgetTo(db, session, { budget, version }) {
  if (!session.resolved_json) return { status: 409, body: { error: 'not a v2 session' } };
  const { fit, view } = fitRunning(db, session, budget);
  if (view.version !== version) return { status: 409, body: { error: 'session changed', preview: view } };
  const adaptations = { ...(parseAdaptations(session.adaptations_json) ?? {}) };
  const next = toAdaptation(fit);
  if (next) adaptations.budget = next;
  else delete adaptations.budget;
  db.prepare('UPDATE sessions SET adaptations_json = ? WHERE id = ?').run(JSON.stringify(adaptations), session.id);
  return { status: 200, body: { ok: true, adaptations, preview: fitRunning(db, { ...session, adaptations_json: JSON.stringify(adaptations) }, budget).view } };
}
