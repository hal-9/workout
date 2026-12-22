import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { detectNewRecords } from 'shared/records';
import { MODEL, runEvaluation } from '../evaluation.js';
import { notifyFriendsOfFinish } from '../push.js';
import { exerciseSchema, planPhaseAt, slotsOfWeek } from 'shared';
import { allPlanExercises } from 'shared/exerciseProgress';
import { activePlan, finishedSessions, parseAdaptations, parseSnapshot, sessionContents } from '../sessionExercises.js';
import {
  confirmIntervalStages,
  intervalProgressFor,
  intervalSchema,
  knownExerciseId,
  reresolveSession,
  resolveSchema,
  saveIntervalProgress,
  startSchema,
  startV2Session,
} from '../planV2Sessions.js';
import { todayLocal } from '../planSchedule.js';
import { applyBudgetTo, applySchema, budgetSchema, fitStart, previewBudget, previewSchema } from '../sessionBudget.js';

function setLogsForSession(db, sessionId) {
  return db
    .prepare(
      'SELECT exercise_id, set_number, reps, weight_kg, duration_s, set_type, superset_group, band_count, band_kg, load_kg, band_label, distance_m FROM set_logs WHERE session_id = ? ORDER BY set_number'
    )
    .all(sessionId);
}

// Timer-Start = erster geloggter Satz, nicht die Session-Erstellung.
function firstSetAt(db, sessionId) {
  const row = db
    .prepare('SELECT MIN(created_at) AS first_set_at FROM set_logs WHERE session_id = ?')
    .get(sessionId);
  return row?.first_set_at ?? null;
}

function rpeForSession(db, sessionId) {
  return db
    .prepare('SELECT exercise_id, rpe, rir FROM exercise_rpe WHERE session_id = ?')
    .all(sessionId);
}

// Alle früheren beendeten Sessions des Nutzers, gruppiert für die Rekord-Erkennung.
function makeDayNameResolver(db) {
  const dayNamesByPlan = new Map();
  return function dayName(planId, dayKey) {
    if (!dayNamesByPlan.has(planId)) {
      const planRow = db.prepare('SELECT json_payload FROM plans WHERE id = ?').get(planId);
      const days = planRow ? JSON.parse(planRow.json_payload).days : [];
      dayNamesByPlan.set(planId, new Map(days.map((d) => [d.key, d.name])));
    }
    return dayNamesByPlan.get(planId).get(dayKey) ?? dayKey;
  };
}

// Übungs-Definition zu einer geloggten exercise_id: aus dem Plan-Snapshot der
// Session, damit Pläne, die sich seither geändert haben, die Historie nicht
// verfälschen. Getauschte Übungen stehen nicht im Plan — die löst die
// Bibliothek im Frontend über die Id auf.
function makeExerciseResolver(db) {
  const byPlan = new Map();
  return function exerciseDef(planId, exerciseId) {
    if (!byPlan.has(planId)) {
      const planRow = db.prepare('SELECT json_payload FROM plans WHERE id = ?').get(planId);
      const plan = planRow ? JSON.parse(planRow.json_payload) : null;
      byPlan.set(planId, new Map(allPlanExercises(plan).map((ex) => [ex.id, ex])));
    }
    const ex = byPlan.get(planId).get(exerciseId);
    if (!ex) return { id: exerciseId };
    return { id: ex.id, name: ex.name, muscle: ex.muscle, phase: ex.phase ?? 'main', zones: ex.zones };
  };
}

// Geloggte Übungen je Session (nur was wirklich abgehakt wurde), inklusive
// Satzzahl — Grundlage für die Trainingslast-Karte.
function loggedExercisesBySession(db, userId, from, to) {
  const rows = db
    .prepare(
      `SELECT sl.session_id, sl.exercise_id, COUNT(*) AS sets
       FROM set_logs sl
       JOIN sessions s ON s.id = sl.session_id
       WHERE s.user_id = ? AND s.status = 'finished'
         AND s.finished_at >= ? AND s.finished_at < ?
       GROUP BY sl.session_id, sl.exercise_id
       ORDER BY MIN(sl.set_number)`
    )
    .all(userId, from, to);

  const bySession = new Map();
  for (const row of rows) {
    if (!bySession.has(row.session_id)) bySession.set(row.session_id, []);
    bySession.get(row.session_id).push(row);
  }
  return bySession;
}

const sqlTs = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const rangeSchema = z.object({
  from: z.string().regex(sqlTs),
  to: z.string().regex(sqlTs),
});

const setKeySchema = z.object({
  exercise_id: z.string().min(1),
  set_number: z.number().int().min(1),
});

const rpeSchema = z.object({
  exercise_id: z.string().min(1),
  rpe: z.number().int().min(1).max(10).nullable(),
  // RIR 0–5 = Anstrengung des letzten Arbeitssatzes; null = unbekannt (≠ 0).
  rir: z.number().int().min(0).max(5).nullable().optional(),
  event_id: z.string().max(100).optional(),
});

const finishSchema = z.object({
  note: z.string().max(1000).nullable().optional(),
});

const noteSchema = z.object({
  note: z.string().max(1000).nullable(),
});

const setSchema = setKeySchema
  .extend({
    reps: z.number().int().nullable(),
    weight_kg: z.number().nullable(),
    duration_s: z.number().int().nullable(),
    set_type: z.enum(['warmup', 'working', 'drop', 'failure']).optional().default('working'),
    superset_group: z.number().int().nullable().optional(),
    // Band-Unterstützung (Klimmzug mit Band): Anzahl Bänder + Nennwert je Band.
    band_count: z.number().int().min(0).nullable().optional(),
    band_kg: z.number().positive().nullable().optional(),
    // v2: Last bei Zeitübungen (Tragen, je Hand bzw. Gerät), Bandkennung, Distanz.
    load_kg: z.number().positive().max(1000).nullable().optional(),
    band_label: z.string().max(40).nullable().optional(),
    distance_m: z.number().int().min(0).max(100000).nullable().optional(),
  })
  .refine((data) => (data.reps !== null) !== (data.duration_s !== null), {
    message: 'exactly one of reps/duration_s must be set',
  });

// Übungs-Tausch im Workout: `original_id` = Plan-Übung, `exercise` = Ersatz mit
// eigener Id (die Sätze loggen unter der Ersatz-Id). Gilt nur für diese Session.
const replacementSchema = z.object({
  original_id: z.string().min(1),
  exercise: exerciseSchema,
});

const adaptationsSchema = z.object({
  light: z.boolean().optional(),
  replaced: z.array(replacementSchema).max(30).optional(),
  skipped: z.array(z.string()).optional(),
  order: z.array(z.string()).optional(),
  added: z.array(z.object({
    id: z.string(),
    name: z.string(),
    muscle: z.string().optional(),
    type: z.enum(['bw', 'wt', 'time', 'cardio']),
    sets: z.number().int().min(1).optional(),
    target_reps: z.string().nullable().optional(),
    target_seconds: z.number().nullable().optional(),
    default_weight_kg: z.number().nullable().optional(),
    cue: z.string().optional(),
    video_query: z.string().optional(),
  })).optional(),
});

const readinessSchema = z.object({
  // Alles freiwillig. 1 = schlecht … 5 = sehr gut; Muskelkater 1 = keiner … 5 = sehr stark.
  energy: z.number().int().min(1).max(5).optional(),
  soreness: z.number().int().min(1).max(5).optional(),
  wellbeing: z.number().int().min(1).max(5).optional(),
  pain: z.boolean().optional(),
  time_available_min: z.number().int().min(15).max(180).optional(),
}).refine((r) => Object.values(r).some((v) => v !== undefined), 'Mindestens eine Angabe');

// Eigene Session des Nutzers laden. Antwortet selbst mit 404 und liefert dann null.
function ownSession(db, req, res) {
  const session = db
    .prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!session) res.status(404).json({ error: 'not found' });
  return session ?? null;
}

// Wie ownSession, aber nur laufende Sessions — sonst 409.
function activeSession(db, req, res) {
  const session = ownSession(db, req, res);
  if (session && session.status !== 'active') {
    res.status(409).json({ error: 'session finished' });
    return null;
  }
  return session;
}

function groupSetsByExercise(logs) {
  const byExercise = new Map();
  for (const log of logs) {
    if (!byExercise.has(log.exercise_id)) byExercise.set(log.exercise_id, []);
    byExercise.get(log.exercise_id).push(log);
  }
  return byExercise;
}

// Alter Client ohne Termin: offener Termin der laufenden Woche zu day_key.
function planSlotsForWeek(active, dayKey) {
  const today = todayLocal(active.schedule.timezone);
  const phase = planPhaseAt(active.plan, today);
  if (phase.status !== 'running') return null;
  return slotsOfWeek(active.plan, phase.week).find((s) => s.day_key === dayKey) ?? null;
}

export function sessionsRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/sessions/recent', (req, res) => {
    let limit = Number(req.query.limit) || 20;
    limit = Math.min(Math.max(Math.trunc(limit), 1), 50);

    const rows = db
      .prepare(
        `SELECT sessions.id, sessions.plan_id, sessions.day_key, sessions.finished_at,
                sessions.mode, sessions.scheduled_date,
                evaluations.status AS evaluation_status
         FROM sessions
         LEFT JOIN evaluations ON evaluations.session_id = sessions.id
         WHERE sessions.user_id = ? AND sessions.status = 'finished'
         ORDER BY sessions.finished_at DESC
         LIMIT ?`
      )
      .all(req.user.id, limit);

    const dayName = makeDayNameResolver(db);

    const sessions = rows.map((r) => ({
      session_id: r.id,
      day_key: r.day_key,
      day_name: dayName(r.plan_id, r.day_key),
      finished_at: r.finished_at,
      evaluation_status: r.evaluation_status ?? null,
      mode: r.mode ?? null,
      scheduled_date: r.scheduled_date ?? null,
    }));

    const activeRow = db
      .prepare(
        `SELECT id, plan_id, day_key, started_at, note, adaptations_json, readiness_json,
                scheduled_date, mode, resolved_json, revision_group FROM sessions
         WHERE user_id = ? AND status = 'active'
         ORDER BY started_at DESC LIMIT 1`
      )
      .get(req.user.id);

    const active = activeRow
      ? {
          session_id: activeRow.id,
          day_key: activeRow.day_key,
          started_at: activeRow.started_at,
          first_set_at: firstSetAt(db, activeRow.id),
          set_logs: setLogsForSession(db, activeRow.id),
          rpe: rpeForSession(db, activeRow.id),
          note: activeRow.note ?? null,
          adaptations: activeRow.adaptations_json ? JSON.parse(activeRow.adaptations_json) : null,
          readiness: activeRow.readiness_json ? JSON.parse(activeRow.readiness_json) : null,
          plan_id: activeRow.plan_id,
          scheduled_date: activeRow.scheduled_date ?? null,
          mode: activeRow.mode ?? null,
          revision_group: activeRow.revision_group ?? null,
          resolved: parseSnapshot(activeRow.resolved_json),
          interval_progress: activeRow.resolved_json ? intervalProgressFor(db, activeRow.id) : [],
        }
      : null;

    res.json({ sessions, active });
  });

  router.get('/sessions', (req, res) => {
    const parsed = rangeSchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const { from, to } = parsed.data;

    const rows = db
      .prepare(
        `SELECT id, plan_id, day_key, started_at, finished_at, scheduled_date, mode
         FROM sessions
         WHERE user_id = ? AND status = 'finished'
           AND finished_at >= ? AND finished_at < ?
         ORDER BY finished_at ASC`
      )
      .all(req.user.id, from, to);

    const dayName = makeDayNameResolver(db);
    const exerciseDef = makeExerciseResolver(db);
    const logged = loggedExercisesBySession(db, req.user.id, from, to);

    res.json({
      sessions: rows.map((r) => ({
        session_id: r.id,
        day_key: r.day_key,
        day_name: dayName(r.plan_id, r.day_key),
        started_at: r.started_at,
        finished_at: r.finished_at,
        scheduled_date: r.scheduled_date ?? null,
        mode: r.mode ?? null,
        exercises: (logged.get(r.id) ?? []).map((log) => ({
          ...exerciseDef(r.plan_id, log.exercise_id),
          sets: log.sets,
        })),
      })),
    });
  });

  router.get('/sessions/:id/summary', (req, res) => {
    const session = ownSession(db, req, res);
    if (!session) return;

    const { day, exercises: exerciseMeta } = sessionContents(db, session);
    const exerciseNames = new Map([...exerciseMeta].map(([id, e]) => [id, e.name]));

    const logs = setLogsForSession(db, session.id);
    const summary = {
      exercises: [...groupSetsByExercise(logs).entries()].map(([exercise_id, sets]) => ({
        exercise_id,
        name: exerciseNames.get(exercise_id) ?? exercise_id,
        sets,
      })),
    };

    const evaluation = db.prepare('SELECT 1 FROM evaluations WHERE session_id = ?').get(session.id);

    res.json({
      session_id: session.id,
      day_key: session.day_key,
      day_name: day?.name ?? session.day_key,
      finished_at: session.finished_at,
      evaluation: Boolean(evaluation),
      summary,
    });
  });

  router.post('/sessions', (req, res) => {
    const { day_key } = req.body || {};
    const existingFor = (session) => ({
      set_logs: setLogsForSession(db, session.id),
      rpe: rpeForSession(db, session.id),
      note: session.note ?? null,
      interval_progress: intervalProgressFor(db, session.id),
    });

    const active = activePlan(db, req.user.id);
    const v2Request = req.body?.scheduled_date !== undefined || req.body?.plan_id !== undefined;
    if (v2Request || active?.schema_version === 2) {
      let body = req.body ?? {};
      // Alter Client (nur day_key) bei aktivem v2-Plan: Termin dieser Woche ableiten.
      if (!v2Request && active?.schedule) {
        const slot = planSlotsForWeek(active, day_key);
        if (!slot) return res.status(409).json({ error: 'no open slot for day_key' });
        body = { plan_id: active.id, scheduled_date: slot.date, day_key };
      }
      const { budget = null, ...start } = body;
      const parsed = startSchema.safeParse(start);
      const parsedBudget = budgetSchema.safeParse(budget);
      if (!parsedBudget.success) {
        return res.status(422).json({ error: 'validation failed', details: parsedBudget.error.issues });
      }
      if (!parsed.success) {
        return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
      }
      let input = parsed.data;
      let adaptations = null;
      if (budget != null) {
        // Der Server rechnet die Kürzung selbst; die Vorschau galt für genau diese Revision.
        const { client_request_id: _id, ...slot } = input;
        const fit = fitStart(db, req.user.id, { ...slot, budget });
        if (fit.status === 200) {
          if (active && input.plan_id !== active.id) {
            return res.status(409).json({ error: 'plan changed', preview: fit.body });
          }
          input = { ...input, mode: fit.mode };
          adaptations = fit.adaptation ? { budget: fit.adaptation } : null;
        }
      }
      const result = startV2Session(db, req.user.id, input, existingFor, adaptations);
      return res.status(result.status).json(result.body);
    }

    if (!active) {
      return res.status(409).json({ error: 'no active plan' });
    }
    if (!active.plan.days.some((d) => d.key === day_key)) {
      return res.status(422).json({ error: 'unknown day_key' });
    }

    const existing = db
      .prepare(
        `SELECT * FROM sessions
         WHERE user_id = ? AND day_key = ? AND status = 'active'
           AND started_at > datetime('now', '-1 day')`
      )
      .get(req.user.id, day_key);

    if (existing) {
      return res.json({
        session_id: existing.id,
        resumed: true,
        set_logs: setLogsForSession(db, existing.id),
        rpe: rpeForSession(db, existing.id),
        note: existing.note ?? null,
      });
    }

    const sessionId = db.transaction(() => {
      db.prepare(
        `UPDATE sessions SET status = 'discarded' WHERE user_id = ? AND status = 'active'`
      ).run(req.user.id);

      const info = db
        .prepare(
          'INSERT INTO sessions (user_id, plan_id, day_key) VALUES (?, ?, ?)'
        )
        .run(req.user.id, active.id, day_key);
      return info.lastInsertRowid;
    })();

    res.status(201).json({ session_id: sessionId, resumed: false, set_logs: [], rpe: [], note: null });
  });

  // Vorschau eines Zeitbudgets für Start oder Rest — ohne Schreibwirkung.
  router.post('/sessions/preview', (req, res) => {
    const parsed = previewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const result = previewBudget(db, req.user.id, parsed.data);
    res.status(result.status).json(result.body);
  });

  router.post('/sessions/:id/budget', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;
    const parsed = applySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const result = applyBudgetTo(db, session, parsed.data);
    res.status(result.status).json(result.body);
  });

  router.post('/sessions/:id/sets', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const result = setSchema.safeParse(req.body);
    if (!result.success) {
      return res.status(422).json({ error: 'validation failed', details: result.error.issues });
    }
    const { exercise_id, set_number, reps, weight_kg, duration_s, set_type, superset_group, band_count, band_kg, load_kg, band_label, distance_m } = result.data;
    if (!knownExerciseId(session, exercise_id)) {
      return res.status(422).json({ error: 'unknown exercise_id' });
    }

    db.prepare(
      `INSERT INTO set_logs (session_id, exercise_id, set_number, reps, weight_kg, duration_s, set_type, superset_group, band_count, band_kg, load_kg, band_label, distance_m)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, exercise_id, set_number)
       DO UPDATE SET reps = excluded.reps, weight_kg = excluded.weight_kg,
         duration_s = excluded.duration_s, set_type = excluded.set_type,
         superset_group = excluded.superset_group, band_count = excluded.band_count,
         band_kg = excluded.band_kg, load_kg = excluded.load_kg, band_label = excluded.band_label,
         distance_m = excluded.distance_m, updated_at = datetime('now')`
    ).run(session.id, exercise_id, set_number, reps, weight_kg, duration_s, set_type ?? 'working', superset_group ?? null, band_count ?? null, band_kg ?? null, load_kg ?? null, band_label ?? null, distance_m ?? null);

    res.json({ ok: true });
  });

  router.delete('/sessions/:id/sets', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const result = setKeySchema.safeParse(req.body);
    if (!result.success) {
      return res.status(422).json({ error: 'validation failed', details: result.error.issues });
    }
    const { exercise_id, set_number } = result.data;

    db.prepare(
      'DELETE FROM set_logs WHERE session_id = ? AND exercise_id = ? AND set_number = ?'
    ).run(session.id, exercise_id, set_number);

    res.json({ ok: true });
  });

  router.post('/sessions/:id/rpe', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const result = rpeSchema.safeParse(req.body);
    if (!result.success) {
      return res.status(422).json({ error: 'validation failed', details: result.error.issues });
    }
    const { exercise_id, rpe, rir, event_id } = result.data;

    if (rpe === null && (rir === null || rir === undefined)) {
      db.prepare('DELETE FROM exercise_rpe WHERE session_id = ? AND exercise_id = ?').run(
        session.id,
        exercise_id
      );
      return res.json({ ok: true, rpe: null, rir: null });
    }

    db.prepare(
      `INSERT INTO exercise_rpe (session_id, exercise_id, rpe, rir, event_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (session_id, exercise_id)
       DO UPDATE SET rpe = excluded.rpe, rir = excluded.rir, event_id = excluded.event_id, updated_at = datetime('now')`
    ).run(session.id, exercise_id, rpe, rir ?? null, event_id ?? null);

    res.json({ ok: true, rpe, rir: rir ?? null });
  });

  // Notiz wird schon während der Session gespeichert, damit ein Reload sie nicht verliert.
  router.post('/sessions/:id/note', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const result = noteSchema.safeParse(req.body);
    if (!result.success) {
      return res.status(422).json({ error: 'validation failed', details: result.error.issues });
    }

    const note = result.data.note?.trim() || null;
    db.prepare('UPDATE sessions SET note = ? WHERE id = ?').run(note, session.id);
    res.json({ ok: true, note });
  });

  router.post('/sessions/:id/adaptations', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const parsed = adaptationsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }

    // v2: Modus läuft über /resolve; Tausch nur für Slots ohne geloggte Sätze.
    if (session.resolved_json) {
      if (parsed.data.light !== undefined) return res.status(422).json({ error: 'use /resolve for mode' });
      const logged = new Set(
        db.prepare('SELECT DISTINCT exercise_id FROM set_logs WHERE session_id = ?').all(session.id).map((r) => r.exercise_id)
      );
      const previous = new Map((parseAdaptations(session.adaptations_json)?.replaced ?? []).map((r) => [r.original_id, r]));
      for (const entry of parsed.data.replaced ?? []) {
        const before = previous.get(entry.original_id);
        const changed = !before || before.exercise?.id !== entry.exercise.id;
        if (changed && (logged.has(entry.original_id) || (before && logged.has(before.exercise?.id)))) {
          return res.status(409).json({ error: 'slot has logs', slot_id: entry.original_id });
        }
      }
    }

    // Flach mergen: „leichte Version" und Übungs-Tausch werden unabhängig
    // voneinander geschickt und dürfen sich nicht gegenseitig löschen.
    const merged = { ...(parseAdaptations(session.adaptations_json) ?? {}), ...parsed.data };
    db.prepare('UPDATE sessions SET adaptations_json = ? WHERE id = ?').run(JSON.stringify(merged), session.id);
    res.json({ ok: true, adaptations: merged });
  });

  router.post('/sessions/:id/readiness', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;

    const parsed = readinessSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }

    const json = JSON.stringify(parsed.data);
    db.prepare('UPDATE sessions SET readiness_json = ? WHERE id = ?').run(json, session.id);
    res.json({ ok: true, readiness: parsed.data });
  });

  router.post('/sessions/:id/resolve', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;
    const parsed = resolveSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const result = reresolveSession(db, session, parsed.data);
    res.status(result.status).json(result.body);
  });

  router.post('/sessions/:id/interval', (req, res) => {
    const session = activeSession(db, req, res);
    if (!session) return;
    const parsed = intervalSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const result = saveIntervalProgress(db, session, parsed.data);
    res.status(result.status).json(result.body);
  });

  router.post('/sessions/:id/finish', (req, res) => {
    const session = ownSession(db, req, res);
    if (!session) return;
    if (session.status === 'finished') {
      const logs = setLogsForSession(db, session.id);
      const currentSets = groupSetsByExercise(logs);
      const summary = {
        exercises: [...currentSets.entries()].map(([exercise_id, sets]) => ({
          exercise_id,
          sets,
        })),
      };
      const evaluation = db.prepare('SELECT 1 FROM evaluations WHERE session_id = ?').get(session.id);
      return res.json({
        session_id: session.id,
        summary,
        evaluation: Boolean(evaluation),
        new_records: [],
        already_finished: true,
      });
    }
    if (session.status !== 'active') {
      return res.status(409).json({ error: 'session finished' });
    }

    const parsedFinish = finishSchema.safeParse(req.body ?? {});
    if (!parsedFinish.success) {
      return res.status(422).json({ error: 'validation failed', details: parsedFinish.error.issues });
    }
    const note = parsedFinish.data.note?.trim() || null;

    const logs = setLogsForSession(db, session.id);
    // Plan-Snapshot + getauschte Übungen: auch ein Ersatz kann ein Rekord sein.
    const { exercises } = sessionContents(db, session);
    // Vor dem Statuswechsel lesen, damit die aktuelle Session nicht mit sich selbst verglichen wird.
    const previousSessions = finishedSessions(db, req.user.id);

    db.transaction(() => {
      db.prepare(
        "UPDATE sessions SET status = 'finished', finished_at = datetime('now'), note = ? WHERE id = ?"
      ).run(note, session.id);

      if (logs.length > 0) {
        db.prepare(
          `INSERT INTO evaluations (session_id, model, status) VALUES (?, ?, 'pending')`
        ).run(session.id, MODEL);
      }
      confirmIntervalStages(db, session);
    })();

    if (logs.length > 0) {
      runEvaluation(db, session.id).catch(() => {});
    }
    notifyFriendsOfFinish(db, req.user).catch(() => {});

    const currentSets = groupSetsByExercise(logs);
    const summary = {
      exercises: [...currentSets.entries()].map(([exercise_id, sets]) => ({
        exercise_id,
        sets,
      })),
    };

    // light/short zählen als Termin, aber nicht für Rekorde (keine doppelten PRs aus Kurz-IDs).
    const countsForRecords = (session.mode ?? 'normal') === 'normal';
    const new_records = countsForRecords
      ? detectNewRecords({ days: [{ exercises: [...exercises.values()] }] }, currentSets, previousSessions)
      : [];

    res.json({ session_id: session.id, summary, evaluation: logs.length > 0, new_records });
  });

  router.post('/sessions/:id/discard', (req, res) => {
    const session = ownSession(db, req, res);
    if (!session) return;
    if (session.status === 'discarded') {
      return res.status(409).json({ error: 'already discarded' });
    }

    db.prepare("UPDATE sessions SET status = 'discarded' WHERE id = ?").run(session.id);
    res.json({ ok: true });
  });

  router.post('/sessions/:id/evaluate', (req, res) => {
    const evaluation = db
      .prepare(
        `SELECT evaluations.* FROM evaluations
         JOIN sessions ON sessions.id = evaluations.session_id
         WHERE evaluations.session_id = ? AND sessions.user_id = ?`
      )
      .get(req.params.id, req.user.id);

    if (!evaluation) {
      return res.status(404).json({ error: 'not found' });
    }
    if (evaluation.status !== 'failed') {
      return res.status(409).json({ error: evaluation.status });
    }

    db.prepare(
      "UPDATE evaluations SET status = 'pending', error = NULL, updated_at = datetime('now') WHERE session_id = ?"
    ).run(req.params.id);
    runEvaluation(db, Number(req.params.id)).catch(() => {});

    res.status(202).json({ status: 'pending' });
  });

  router.get('/sessions/:id/evaluation', (req, res) => {
    const evaluation = db
      .prepare(
        `SELECT evaluations.* FROM evaluations
         JOIN sessions ON sessions.id = evaluations.session_id
         WHERE evaluations.session_id = ? AND sessions.user_id = ?`
      )
      .get(req.params.id, req.user.id);

    if (!evaluation) {
      return res.status(404).json({ error: 'not found' });
    }
    if (evaluation.status === 'ok') {
      return res.json({
        status: 'ok',
        summary_md: evaluation.summary_md,
        summary: evaluation.summary_json ? JSON.parse(evaluation.summary_json) : null,
      });
    }
    if (evaluation.status === 'failed') {
      return res.json({ status: 'failed', error: evaluation.error });
    }
    res.json({ status: 'pending' });
  });

  return router;
}
