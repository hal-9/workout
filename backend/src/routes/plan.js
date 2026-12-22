import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { dayNumber, isIsoDate, parsePlan, planPhaseAt } from 'shared';
import { activePlan } from '../sessionExercises.js';
import {
  createRevision,
  currentRevision,
  exportablePlan,
  pendingPlan,
  scheduleForPlan,
  todayLocal,
  v2WritesEnabled,
} from '../planSchedule.js';
import { scheduleView, slotsBetween } from '../planV2Sessions.js';
import { medianDurations, prioritySchema, priorityView, savePriorities } from '../sessionBudget.js';
import { createPause, pauseSchema, removePause } from '../planPauses.js';

// Neue Clients schicken diesen Header. Ein alter (gecachter) Client kennt v2
// nicht und würde beim Speichern einen v2-Plan auf v1 zurückschreiben.
const CLIENT_SCHEMA_HEADER = 'x-plan-schema';

function validationError(res, issues) {
  return res.status(422).json({ error: 'validation failed', details: issues });
}

function hasV2Plan(db, userId) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM plan_schedules WHERE user_id = ? AND state IN ('pending', 'active')")
      .get(userId)
  );
}

function insertPlan(db, userId, plan, active) {
  return Number(
    db
      .prepare('INSERT INTO plans (user_id, name, schema_version, json_payload, active) VALUES (?, ?, ?, ?, ?)')
      .run(userId, plan.name, plan.schema_version, JSON.stringify(plan), active ? 1 : 0).lastInsertRowid
  );
}

function insertSchedule(db, userId, planId, plan, state, revisionGroup) {
  db.prepare(
    `INSERT INTO plan_schedules (plan_id, user_id, start_date, timezone, weeks, state, revision_group)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(planId, userId, plan.start_date, plan.timezone, plan.weeks, state, revisionGroup);
}

export function planRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/plan', (req, res) => {
    const active = activePlan(db, req.user.id);

    if (!active) {
      return res.status(404).json({ error: 'no active plan' });
    }

    res.json({ ...active.plan, plan_id: active.id });
  });

  // Vorschau inklusive vorgemerktem Plan — auch wenn GET /plan noch 404 liefert.
  router.get('/plan/schedule', (req, res) => {
    const view = scheduleView(db, req.user.id);
    if (view.active) view.active.durations = medianDurations(db, req.user.id, view.active.revision_group);
    res.json(view);
  });

  // Belegte Termine eines Zeitraums, auch aus früheren Plänen und Revisionen.
  router.get('/plan/slots', (req, res) => {
    const { from, to } = req.query;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to || dayNumber(to) - dayNumber(from) > 400) {
      return validationError(res, [{ code: 'custom', path: ['from'], message: 'Zeitraum ungültig' }]);
    }
    res.json({ slots: slotsBetween(db, req.user.id, from, to) });
  });

  router.get('/plan/priorities', (req, res) => {
    const view = priorityView(db, req.user.id);
    if (!view) return res.status(404).json({ error: 'no active plan' });
    res.json(view);
  });

  router.put('/plan/priorities', (req, res) => {
    const parsed = prioritySchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error.issues);
    const result = savePriorities(db, req.user.id, parsed.data.priorities);
    res.status(result.status).json(result.body);
  });

  // Pausen: `preview: true` rechnet nur vor, welche Termine betroffen sind.
  router.post('/plan/pauses', (req, res) => {
    const parsed = pauseSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed.error.issues);
    const result = createPause(db, req.user.id, parsed.data, () => scheduleView(db, req.user.id).active);
    res.status(result.status).json(result.body);
  });

  // `end_early=1` beendet eine laufende Pause mit dem gestrigen Tag: die
  // Krankheitstage bleiben pausiert, ab heute zählt der Plan wieder.
  router.delete('/plan/pauses/:id', (req, res) => {
    const result = removePause(db, req.user.id, Number(req.params.id), req.query.end_early === '1');
    res.status(result.status).json(result.body);
  });

  // Plan-JSON ohne plan_id und Laufzeitfelder (Reimport liefert denselben Plan).
  router.get('/plan/export', (req, res) => {
    let plan = null;
    if (req.query.plan_id) {
      const row = db
        .prepare('SELECT json_payload FROM plans WHERE id = ? AND user_id = ?')
        .get(Number(req.query.plan_id), req.user.id);
      plan = row ? JSON.parse(row.json_payload) : null;
    } else {
      plan = activePlan(db, req.user.id)?.plan ?? pendingPlan(db, req.user.id)?.plan ?? null;
    }
    if (!plan) return res.status(404).json({ error: 'not found' });
    res.json(exportablePlan(plan));
  });

  router.delete('/plan/pending', (req, res) => {
    const pending = pendingPlan(db, req.user.id);
    if (!pending) return res.status(404).json({ error: 'no pending plan' });
    db.prepare("UPDATE plan_schedules SET state = 'cancelled' WHERE revision_group = ? AND state = 'pending'").run(
      pending.revision_group
    );
    res.json({ ok: true, cancelled_plan_id: pending.id });
  });

  // Größe begrenzt der globale JSON-Parser (100 kB); der Fixture-Plan hat ~47 kB.
  router.post('/plan', (req, res) => {
    const parsed = parsePlan(req.body);
    if (!parsed.success) return validationError(res, parsed.issues);
    const plan = parsed.data;
    const userId = req.user.id;

    if (parsed.version === 1) {
      if (!(Number(req.get(CLIENT_SCHEMA_HEADER)) >= 2) && hasV2Plan(db, userId)) {
        return res.status(409).json({ error: 'client outdated', message: 'Bitte die App neu laden — dein Plan nutzt Version 2.' });
      }
      const planId = db.transaction(() => {
        db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
        db.prepare("UPDATE plan_schedules SET state = 'cancelled' WHERE user_id = ? AND state = 'active'").run(userId);
        return insertPlan(db, userId, plan, true);
      })();
      return res.status(201).json({ plan_id: planId });
    }

    if (!v2WritesEnabled()) {
      return res.status(503).json({ error: 'v2 disabled', message: 'Version-2-Pläne sind vorübergehend nur lesbar.' });
    }

    const today = todayLocal(plan.timezone);
    const phase = planPhaseAt(plan, today);
    if (phase.status === 'finished') {
      return validationError(res, [
        { code: 'custom', path: ['start_date'], message: 'Der Planzeitraum ist bereits abgelaufen' },
      ]);
    }

    // Bearbeitung: neue Revision derselben Gruppe. Vergangene Sessions behalten
    // ihre alte Revision (Snapshot), neue Termine nutzen die neue.
    const revisionOf = req.query.revision_of ? Number(req.query.revision_of) : null;
    if (revisionOf) {
      const base = scheduleForPlan(db, revisionOf);
      if (!base || base.user_id !== userId) return res.status(404).json({ error: 'plan not found' });
      const current = currentRevision(db, userId, base.revision_group);
      if (!current || !['pending', 'active'].includes(current.state)) {
        return res.status(409).json({ error: 'plan not editable', message: 'Nur laufende oder vorgemerkte Pläne sind bearbeitbar.' });
      }
      if (JSON.stringify(current.plan) === JSON.stringify(plan)) {
        return res.json({ plan_id: current.id, state: current.state, unchanged: true });
      }
      if (current.state === 'active' && (plan.start_date !== current.start_date || plan.weeks !== current.weeks)) {
        return validationError(res, [
          { code: 'custom', path: ['start_date'], message: 'Start und Wochenzahl sind nach dem Start fest' },
        ]);
      }
      const planId = createRevision(db, userId, current, plan);
      return res.status(201).json({ plan_id: planId, state: current.state, revision_of: current.id });
    }

    // Identischer Retry: dieselbe Antwort, keine zweite Zeile.
    const existing = db
      .prepare(
        `SELECT p.id, p.json_payload, ps.state FROM plan_schedules ps JOIN plans p ON p.id = ps.plan_id
         WHERE ps.user_id = ? AND ps.state IN ('pending', 'active') ORDER BY p.id DESC`
      )
      .all(userId)
      .find((row) => row.json_payload === JSON.stringify(plan));
    if (existing) return res.json({ plan_id: existing.id, state: existing.state, idempotent: true });

    const pending = pendingPlan(db, userId);
    const replace = req.query.replace === '1' || req.query.replace === 'true';
    if (pending && !replace) {
      return res.status(409).json({
        error: 'pending plan exists',
        message: 'Es ist schon ein Plan vorgemerkt. Bewusst ersetzen?',
        pending: { plan_id: pending.id, name: pending.name, start_date: pending.start_date },
      });
    }

    const startsLater = phase.status === 'before';
    const planId = db.transaction(() => {
      if (pending) {
        db.prepare("UPDATE plan_schedules SET state = 'cancelled' WHERE revision_group = ? AND state = 'pending'").run(
          pending.revision_group
        );
      }
      if (!startsLater) {
        db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
        db.prepare("UPDATE plan_schedules SET state = 'finished' WHERE user_id = ? AND state = 'active'").run(userId);
      }
      const id = insertPlan(db, userId, plan, !startsLater);
      insertSchedule(db, userId, id, plan, startsLater ? 'pending' : 'active', id);
      return id;
    })();

    res.status(201).json({ plan_id: planId, state: startsLater ? 'pending' : 'active', start_date: plan.start_date });
  });

  return router;
}
