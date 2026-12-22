import { z } from 'zod';
import {
  addDays,
  blockForWeek,
  checkpointDates,
  findSlot,
  planEndDate,
  planPhaseAt,
  localDateOf,
  planSlots,
  resolveSession,
  scheduleAt,
  slotsOfWeek,
  V2_MODES,
  WEEKDAY_KEYS,
  weekdayOf,
} from 'shared';
import { LIBRARY } from 'shared/library';
import { activePlan, parseAdaptations, parseSnapshot } from './sessionExercises.js';
import { pendingPlan, todayLocal } from './planSchedule.js';
import { pausesFor } from './planPauses.js';
import { withTravel } from './travel.js';

// Termine, Sessions und Laufstufen der v2-Pläne. Der Server rechnet jede
// Einheit beim Start selbst neu aus (resolveSession) und friert sie als
// Snapshot ein — Resume, Historie und Auswertung lesen nur noch den Snapshot.

const idList = z.array(z.string().regex(/^[a-z]+(-[a-z]+)*$/)).max(40);

export const startSchema = z
  .object({
    plan_id: z.number().int().positive(),
    scheduled_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    day_key: z.string().min(1).max(100),
    mode: z.enum(V2_MODES).default('normal'),
    client_request_id: z.string().min(8).max(100).optional(),
    alternatives: idList.optional(),
    repeat_stage: idList.optional(),
    interval_work: z.record(z.string(), z.number().int().positive()).optional(),
  })
  .strict();

export const resolveSchema = z
  .object({
    mode: z.enum(V2_MODES).optional(),
    alternatives: idList.optional(),
    repeat_stage: idList.optional(),
    interval_work: z.record(z.string(), z.number().int().positive()).optional(),
  })
  .strict();

export const intervalSchema = z
  .object({
    exercise_id: z.string().min(1).max(100),
    event_id: z.string().min(8).max(100),
    seq: z.number().int().min(0),
    status: z.enum(['running', 'paused', 'done', 'aborted']),
    segment: z.enum(['work', 'recovery', 'done']),
    round: z.number().int().min(1).max(1000),
    remaining_s: z.number().int().min(0).max(86400),
    ends_at: z.string().datetime().nullable(),
    elapsed_s: z.number().int().min(0).max(86400),
    distance_m: z.number().int().min(0).max(100000).nullable().optional(),
  })
  .strict();

/** Bestätigte Laufstufen und zuletzt gewählte Alternativen je Slot. */
export function userState(db, userId, revisionGroup) {
  const interval_stages = Object.fromEntries(
    db
      .prepare('SELECT interval_key, stage FROM interval_stages WHERE user_id = ? AND revision_group = ?')
      .all(userId, revisionGroup)
      .map((r) => [r.interval_key, r.stage])
  );
  const chosen = new Map();
  const rows = db
    .prepare(
      `SELECT resolved_json FROM sessions
       WHERE user_id = ? AND revision_group = ? AND resolved_json IS NOT NULL AND status != 'discarded'
       ORDER BY id ASC`
    )
    .all(userId, revisionGroup);
  for (const row of rows) {
    for (const e of parseSnapshot(row.resolved_json)?.exercises ?? []) {
      if (e.planned_alternative) chosen.set(e.slot_id, e.variant_of != null);
    }
  }
  return { interval_stages, alternatives: [...chosen].filter(([, alt]) => alt).map(([slot]) => slot) };
}

function slotSessions(db, userId, revisionGroup) {
  return db
    .prepare(
      `SELECT id, scheduled_date, day_key, status, mode, finished_at, training_week, resolved_json FROM sessions
       WHERE user_id = ? AND revision_group = ? AND scheduled_date IS NOT NULL AND status != 'discarded'`
    )
    .all(userId, revisionGroup);
}

const slotKey = (date, dayKey) => `${date}|${dayKey}`;

/**
 * Termine einer Revisionsgruppe. Jede Woche folgt der Revision, die an ihrem
 * Sonntag galt — eine spätere Änderung schreibt vergangene Wochen nicht um.
 * Erledigte Termine, die keine Revision mehr kennt, bleiben über ihren Snapshot.
 */
function groupSlots(db, userId, revisionGroup, timezone) {
  const revisions = db
    .prepare(
      `SELECT p.json_payload, p.created_at FROM plan_schedules ps JOIN plans p ON p.id = ps.plan_id
       WHERE ps.user_id = ? AND ps.revision_group = ? ORDER BY p.id ASC`
    )
    .all(userId, revisionGroup)
    .map((r) => ({
      plan: JSON.parse(r.json_payload),
      since: localDateOf(new Date(`${r.created_at.replace(' ', 'T')}Z`), timezone),
    }));
  const slots = [];
  const weeks = revisions.at(-1).plan.weeks;
  for (let week = 1; week <= weeks; week += 1) {
    const sunday = addDays(revisions.at(-1).plan.start_date, week * 7 - 1);
    const { plan } = revisions.findLast((r) => r.since <= sunday) ?? revisions[0];
    for (const slot of slotsOfWeek(plan, week)) {
      const day = plan.days.find((d) => d.key === slot.day_key);
      slots.push({ ...slot, name: day.name, focus: day.focus, weekday: day.weekday, minutes: day.minutes, status: 'open', session_id: null, mode: null, finished_at: null });
    }
  }

  const byKey = new Map(slots.map((s) => [slotKey(s.date, s.day_key), s]));
  const moved = [];
  for (const row of slotSessions(db, userId, revisionGroup)) {
    const state = {
      status: row.status === 'finished' ? 'done' : 'active',
      session_id: row.id,
      mode: row.mode ?? null,
      finished_at: row.finished_at ?? null,
    };
    const slot = byKey.get(slotKey(row.scheduled_date, row.day_key));
    if (slot) Object.assign(slot, state);
    else moved.push({ row, state });
  }
  for (const { row, state } of moved) {
    // Tag nachträglich verschoben: die erledigte Einheit ersetzt ihren offenen Zwilling.
    const twin = slots.findIndex((s) => s.week === row.training_week && s.day_key === row.day_key && !s.session_id);
    if (twin >= 0) slots.splice(twin, 1);
    const day = parseSnapshot(row.resolved_json)?.day;
    slots.push({
      date: row.scheduled_date,
      week: row.training_week,
      day_key: row.day_key,
      name: day?.name ?? row.day_key,
      focus: day?.focus ?? '',
      weekday: WEEKDAY_KEYS[weekdayOf(row.scheduled_date)],
      minutes: day?.minutes ?? null,
      ...state,
    });
  }
  return slots.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function planView(db, userId, active) {
  const { plan, schedule } = active;
  const view = scheduleAt(
    {
      plan_id: active.id,
      name: plan.name,
      revision_group: schedule.revision_group,
      state: schedule.state,
      start_date: plan.start_date,
      end_date: planEndDate(plan),
      weeks: plan.weeks,
      timezone: schedule.timezone,
      slots: groupSlots(db, userId, schedule.revision_group, schedule.timezone),
      pauses: pausesFor(db, userId, schedule.revision_group),
      checkpoints: checkpointDates(plan),
      user_state: userState(db, userId, schedule.revision_group),
    },
    todayLocal(schedule.timezone)
  );
  return { ...withTravel(db, userId, view, plan), block: view.week ? blockForWeek(plan, view.week) : null };
}

/**
 * Geplante Termine eines Zeitraums über alle v2-Pläne des Nutzers — nur, was ein
 * Plan belegt. Ein abgelöster Plan gilt bis zum Start des nächsten; von einem
 * abgebrochenen bleiben die Termine mit Session.
 */
export function slotsBetween(db, userId, from, to) {
  activePlan(db, userId); // fällige Vormerkung zuerst umschalten
  const groups = db
    .prepare(
      `SELECT ps.revision_group, ps.state, ps.start_date, ps.timezone, ps.weeks FROM plan_schedules ps
       WHERE ps.user_id = ? AND ps.state IN ('active', 'finished', 'cancelled') ORDER BY ps.start_date ASC, ps.plan_id ASC`
    )
    .all(userId);
  const started = groups.filter((g) => g.state !== 'cancelled');
  return groups
    .flatMap((group) => {
      const next = started.find((g) => g.start_date > group.start_date);
      const view = scheduleAt(
        {
          start_date: group.start_date,
          weeks: group.weeks,
          slots: groupSlots(db, userId, group.revision_group, group.timezone),
          pauses: pausesFor(db, userId, group.revision_group),
        },
        todayLocal(group.timezone)
      );
      return view.slots
        .filter((s) => s.session_id || (group.state !== 'cancelled' && (!next || s.date < next.start_date)))
        .map((s) => ({ ...s, revision_group: group.revision_group }));
    })
    .filter((s) => s.date >= from && s.date <= to)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** GET /plan/schedule: heute gültiger v2-Plan und Vormerkung. */
export function scheduleView(db, userId) {
  const active = activePlan(db, userId);
  const pending = pendingPlan(db, userId);
  const today = todayLocal();
  return {
    today,
    active_schema_version: active?.schema_version ?? null,
    active: active?.schedule && active.schema_version === 2 ? planView(db, userId, active) : null,
    pending: pending
      ? {
          plan_id: pending.id,
          name: pending.name,
          start_date: pending.start_date,
          days_until_start: planPhaseAt(pending.plan, today).days_until_start,
          weeks: pending.plan.weeks,
          slots_count: planSlots(pending.plan).length,
          plan: pending.plan,
        }
      : null,
  };
}

/** Darf diese exercise_id in der Session geloggt werden? Snapshot, Tausch oder Bibliothek. */
const libraryIds = new Set(LIBRARY.map((e) => e.id));
export function knownExerciseId(session, exerciseId) {
  const snapshot = parseSnapshot(session.resolved_json);
  if (!snapshot) return true; // v1: wie bisher
  if (snapshot.exercises.some((e) => e.id === exerciseId)) return true;
  const replaced = parseAdaptations(session.adaptations_json)?.replaced ?? [];
  if (replaced.some((r) => r.exercise?.id === exerciseId)) return true;
  return libraryIds.has(exerciseId.replace(/-\d+$/, ''));
}

function sessionPayload(db, session, resumed) {
  return {
    session_id: session.id,
    resumed,
    plan_id: session.plan_id,
    scheduled_date: session.scheduled_date,
    mode: session.mode,
    resolved: parseSnapshot(session.resolved_json),
    adaptations: parseAdaptations(session.adaptations_json),
  };
}

function cleanState(plan, slotDay, input, confirmed) {
  const withAlternative = new Set(slotDay.exercises.filter((e) => e.alternative).map((e) => e.id));
  const intervalKeys = new Set(Object.keys(plan.intervals));
  return {
    alternatives: (input.alternatives ?? []).filter((id) => withAlternative.has(id)),
    repeat_stage: (input.repeat_stage ?? []).filter((key) => intervalKeys.has(key)),
    interval_work: Object.fromEntries(
      Object.entries(input.interval_work ?? {}).filter(([key]) => intervalKeys.has(key))
    ),
    interval_stages: confirmed,
  };
}

// Darf dieser Termin jetzt trainiert werden?
function checkSlot(db, userId, input) {
  const active = activePlan(db, userId);
  if (!active?.schedule || active.schema_version !== 2) {
    const pending = pendingPlan(db, userId);
    return pending && pending.id === input.plan_id
      ? { status: 409, body: { error: 'plan not started', start_date: pending.start_date } }
      : { status: 409, body: { error: 'no active plan' } };
  }
  const owner = db.prepare('SELECT revision_group FROM plan_schedules WHERE plan_id = ? AND user_id = ?').get(input.plan_id, userId);
  if (!owner) return { status: 404, body: { error: 'plan not found' } };
  if (owner.revision_group !== active.schedule.revision_group) {
    return { status: 409, body: { error: 'plan replaced' } };
  }

  const { plan, schedule } = active;
  const slotDay = plan.days.find((d) => d.key === input.day_key);
  if (!slotDay) return { status: 422, body: { error: 'unknown day_key' } };
  const today = todayLocal(schedule.timezone);
  const phase = planPhaseAt(plan, today);
  if (phase.status === 'before') return { status: 409, body: { error: 'plan not started', start_date: plan.start_date } };
  if (phase.status === 'finished' || schedule.state === 'finished') return { status: 409, body: { error: 'plan finished' } };
  const slot = findSlot(plan, input.scheduled_date, input.day_key);
  if (!slot) return { status: 422, body: { error: 'no slot on this date' } };
  if (slot.week !== phase.week) return { status: 409, body: { error: 'slot not in current week' } };
  return { status: 200, active, plan, schedule, slotDay, slot };
}

/** Snapshot, den ein Start jetzt ergäbe — ohne Schreibwirkung. */
export function previewSnapshot(db, userId, input) {
  const checked = checkSlot(db, userId, input);
  if (checked.status !== 200) return checked;
  const { active, plan, schedule, slotDay, slot } = checked;
  const state = cleanState(plan, slotDay, input, userState(db, userId, schedule.revision_group).interval_stages);
  const snapshot = resolveSession(plan, { scheduledDate: slot.date, dayKey: slot.day_key, mode: input.mode, state });
  return { status: 200, revisionGroup: schedule.revision_group, snapshot: { ...snapshot, plan_id: active.id, state } };
}

/**
 * Startet (oder setzt fort) die Session eines Termins. Liefert { status, body }.
 * 409: vor Start, abgelaufen, Termin nicht in dieser Woche, Termin erledigt.
 * 422: unbekannter Tag oder kein Termin an dem Datum.
 */
export function startV2Session(db, userId, input, existingFor, adaptations = null) {
  if (input.client_request_id) {
    const retry = db
      .prepare('SELECT * FROM sessions WHERE user_id = ? AND client_request_id = ?')
      .get(userId, input.client_request_id);
    if (retry) return { status: 200, body: { ...existingFor(retry), ...sessionPayload(db, retry, true) } };
  }

  const checked = checkSlot(db, userId, input);
  if (checked.status !== 200) return checked;
  const { active, plan, schedule, slotDay, slot } = checked;

  if (pausesFor(db, userId, schedule.revision_group).some((p) => p.from_date <= slot.date && slot.date <= p.to_date)) {
    const running = db
      .prepare(
        `SELECT 1 FROM sessions WHERE user_id = ? AND revision_group = ? AND scheduled_date = ? AND day_key = ? AND status = 'active'`
      )
      .get(userId, schedule.revision_group, slot.date, slot.day_key);
    if (!running) return { status: 409, body: { error: 'slot paused' } };
  }

  const taken = db
    .prepare(
      `SELECT * FROM sessions WHERE user_id = ? AND revision_group = ? AND scheduled_date = ? AND day_key = ?
         AND status IN ('active', 'finished')`
    )
    .get(userId, schedule.revision_group, slot.date, slot.day_key);
  if (taken?.status === 'active') return { status: 200, body: { ...existingFor(taken), ...sessionPayload(db, taken, true) } };
  if (taken) return { status: 409, body: { error: 'slot done', session_id: taken.id } };

  const state = cleanState(plan, slotDay, input, userState(db, userId, schedule.revision_group).interval_stages);
  const snapshot = resolveSession(plan, { scheduledDate: slot.date, dayKey: slot.day_key, mode: input.mode, state });
  snapshot.plan_id = active.id;
  snapshot.state = state;

  let sessionId;
  try {
    sessionId = db.transaction(() => {
      db.prepare(`UPDATE sessions SET status = 'discarded' WHERE user_id = ? AND status = 'active'`).run(userId);
      return Number(
        db
          .prepare(
            `INSERT INTO sessions (user_id, plan_id, day_key, scheduled_date, training_week, mode, resolved_json,
                                   client_request_id, revision_group, adaptations_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            userId,
            active.id,
            slot.day_key,
            slot.date,
            slot.week,
            input.mode,
            JSON.stringify(snapshot),
            input.client_request_id ?? null,
            schedule.revision_group,
            adaptations ? JSON.stringify(adaptations) : null
          ).lastInsertRowid
      );
    })();
  } catch (err) {
    // Paralleler Start desselben Termins: der Unique-Index hat entschieden.
    if (!String(err.message).includes('UNIQUE')) throw err;
    const winner =
      (input.client_request_id &&
        db.prepare('SELECT * FROM sessions WHERE user_id = ? AND client_request_id = ?').get(userId, input.client_request_id)) ||
      db
        .prepare(
          `SELECT * FROM sessions WHERE user_id = ? AND revision_group = ? AND scheduled_date = ? AND day_key = ?
             AND status IN ('active', 'finished')`
        )
        .get(userId, schedule.revision_group, slot.date, slot.day_key);
    if (!winner) throw err;
    if (winner.status === 'finished') return { status: 409, body: { error: 'slot done', session_id: winner.id } };
    return { status: 200, body: { ...existingFor(winner), ...sessionPayload(db, winner, true) } };
  }

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  return { status: 201, body: { ...existingFor(session), ...sessionPayload(db, session, false) } };
}

/**
 * Modus, Alternative oder Laufstufe vor dem Loggen ändern. Moduswechsel nur vor
 * dem ersten Satz; Varianten- und Stufenwechsel nur für Übungen ohne Logs.
 */
export function reresolveSession(db, session, input) {
  const snapshot = parseSnapshot(session.resolved_json);
  if (!snapshot) return { status: 409, body: { error: 'not a v2 session' } };
  const planRow = db.prepare('SELECT json_payload FROM plans WHERE id = ?').get(session.plan_id);
  const plan = JSON.parse(planRow.json_payload);
  const slotDay = plan.days.find((d) => d.key === session.day_key);
  const logged = new Set(
    db.prepare('SELECT DISTINCT exercise_id FROM set_logs WHERE session_id = ?').all(session.id).map((r) => r.exercise_id)
  );
  const progressed = new Set(
    db.prepare('SELECT exercise_id FROM interval_progress WHERE session_id = ?').all(session.id).map((r) => r.exercise_id)
  );
  const mode = input.mode ?? snapshot.mode;
  if (mode !== snapshot.mode && (logged.size || progressed.size)) {
    return { status: 409, body: { error: 'mode locked', message: 'Modus nur vor dem ersten Satz wechselbar.' } };
  }
  const state = cleanState(plan, slotDay, { ...snapshot.state, ...input }, snapshot.state?.interval_stages ?? {});
  const next = resolveSession(plan, { scheduledDate: session.scheduled_date, dayKey: session.day_key, mode, state });
  const before = new Map(snapshot.exercises.map((e) => [e.slot_id, e]));
  for (const e of next.exercises) {
    const old = before.get(e.slot_id);
    if (!old || JSON.stringify(old) === JSON.stringify(e)) continue;
    if (logged.has(old.id) || progressed.has(old.id)) {
      return { status: 409, body: { error: 'slot has logs', slot_id: e.slot_id } };
    }
  }
  next.plan_id = snapshot.plan_id;
  next.state = state;
  db.prepare('UPDATE sessions SET mode = ?, resolved_json = ? WHERE id = ?').run(mode, JSON.stringify(next), session.id);
  return { status: 200, body: { ok: true, mode, resolved: next } };
}

/** Timer-Stand speichern. Ältere Ereignisse (seq) überschreiben keinen neueren Stand. */
export function saveIntervalProgress(db, session, input) {
  const snapshot = parseSnapshot(session.resolved_json);
  const exercise = snapshot?.exercises.find((e) => e.id === input.exercise_id && e.interval_stage);
  if (!exercise) return { status: 422, body: { error: 'not an interval exercise' } };
  db.prepare(
    `INSERT INTO interval_progress (session_id, exercise_id, event_id, seq, status, segment, round, remaining_s,
                                    ends_at, elapsed_s, distance_m, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (session_id, exercise_id) DO UPDATE SET
       event_id = excluded.event_id, seq = excluded.seq, status = excluded.status, segment = excluded.segment,
       round = excluded.round, remaining_s = excluded.remaining_s, ends_at = excluded.ends_at,
       elapsed_s = excluded.elapsed_s, distance_m = excluded.distance_m, updated_at = excluded.updated_at
     WHERE excluded.seq > interval_progress.seq`
  ).run(
    session.id,
    input.exercise_id,
    input.event_id,
    input.seq,
    input.status,
    input.segment,
    input.round,
    input.remaining_s,
    input.ends_at,
    input.elapsed_s,
    input.distance_m ?? null
  );
  return { status: 200, body: { ok: true, progress: intervalProgressFor(db, session.id).find((p) => p.exercise_id === input.exercise_id) } };
}

export function intervalProgressFor(db, sessionId) {
  return db
    .prepare(
      `SELECT exercise_id, event_id, seq, status, segment, round, remaining_s, ends_at, elapsed_s, distance_m
       FROM interval_progress WHERE session_id = ?`
    )
    .all(sessionId);
}

/** Beim Abschluss: vollständig gelaufene Intervalle bestätigen ihre Stufe. */
export function confirmIntervalStages(db, session) {
  const snapshot = parseSnapshot(session.resolved_json);
  if (!snapshot || !session.revision_group) return;
  const done = new Set(
    intervalProgressFor(db, session.id)
      .filter((p) => p.status === 'done')
      .map((p) => p.exercise_id)
  );
  const upsert = db.prepare(
    `INSERT INTO interval_stages (user_id, revision_group, interval_key, stage, session_id) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, revision_group, interval_key) DO UPDATE SET
       stage = excluded.stage, session_id = excluded.session_id, confirmed_at = datetime('now')`
  );
  for (const e of snapshot.exercises) {
    if (e.interval_stage && done.has(e.id)) {
      upsert.run(session.user_id, session.revision_group, e.interval_stage.key, e.interval_stage.index, session.id);
    }
  }
}
