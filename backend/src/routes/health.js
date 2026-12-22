import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { HEALTH_METRIC_KEYS } from 'shared/healthMetrics';
import { dayNumber, isIsoDate } from 'shared';
import { requireAuth } from '../auth.js';
import { requireFeature } from '../features.js';
import {
  IMPORT_SOURCES,
  connectionForToken,
  connectionSchema,
  createConnection,
  deleteImports,
  healthSettings,
  importDays,
  importSchema,
  listConnections,
  manualDaySchema,
  readDays,
  saveHealthSettings,
  saveManualDay,
  settingsSchema,
} from '../health.js';
import { todayLocal } from '../planSchedule.js';

const MAX_RANGE_DAYS = 400;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const invalid = (res, issues) => res.status(422).json({ error: 'validation failed', details: issues });

/**
 * POST /health/import — die einzige Route, die einen Verbindungs-Zugang annimmt.
 * Sie kann nur schreiben, nur eigene freigegebene Metriken. Steht vor den
 * Cookie-Routern und dem globalen JSON-Parser (eigene, kleinere Obergrenze).
 */
export function healthImportRouter(db) {
  const router = Router();
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

  function requireConnection(req, res, next) {
    if (process.env.NODE_ENV !== 'test' && !req.secure && !LOCAL_HOSTS.includes(req.hostname)) {
      return res.status(403).json({ error: 'https required' });
    }
    const [scheme, bearer] = (req.get('authorization') ?? '').split(' ');
    req.healthConnection = scheme === 'Bearer' ? connectionForToken(db, bearer) : null;
    if (!req.healthConnection) return res.status(401).json({ error: 'unauthorized' });
    next();
  }

  router.post('/health/import', limiter, requireFeature('health_import'), requireConnection, express.json({ limit: '16kb' }), (req, res) => {
    const parsed = importSchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error.issues.map(({ path, message }) => ({ path, message })));
    const result = importDays(db, req.healthConnection, parsed.data);
    res.status(result.status).json(result.body);
  });
  return router;
}

export function healthRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/health/days', (req, res) => {
    const { from, to } = req.query;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to || dayNumber(to) - dayNumber(from) >= MAX_RANGE_DAYS) {
      return invalid(res, [{ path: ['from'], message: `Zeitraum ungültig (höchstens ${MAX_RANGE_DAYS} Tage)` }]);
    }
    res.json({ days: readDays(db, req.user.id, from, to) });
  });

  router.put('/health/days/:date', (req, res) => {
    if (!isIsoDate(req.params.date) || req.params.date > todayLocal()) {
      return invalid(res, [{ path: ['date'], message: 'Kein gültiges Datum' }]);
    }
    const parsed = manualDaySchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    res.json({ day: saveManualDay(db, req.user.id, req.params.date, parsed.data) });
  });

  router.delete('/health/imports/:source', (req, res) => {
    if (!IMPORT_SOURCES.includes(req.params.source)) return res.status(404).json({ error: 'unknown source' });
    const parsed = z
      .object({
        confirm: z.literal(true),
        date: z.string().refine(isIsoDate).optional(),
        metric: z.enum(HEALTH_METRIC_KEYS).optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    res.json({ deleted: deleteImports(db, req.user.id, req.params.source, parsed.data) });
  });

  router.get('/health/settings', (req, res) => {
    res.json(healthSettings(db, req.user.id, todayLocal()));
  });

  router.put('/health/settings', (req, res) => {
    const parsed = settingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    saveHealthSettings(db, req.user.id, parsed.data, todayLocal());
    res.json(healthSettings(db, req.user.id, todayLocal()));
  });

  router.get('/health/connections', (req, res) => {
    res.json({ connections: listConnections(db, req.user.id) });
  });

  router.post('/health/connections', requireFeature('health_import'), (req, res) => {
    const parsed = connectionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    res.set('Cache-Control', 'no-store');
    res.status(201).json(createConnection(db, req.user.id, parsed.data));
  });

  router.delete('/health/connections/:id', (req, res) => {
    const { changes } = db
      .prepare("UPDATE health_connections SET revoked_at = COALESCE(revoked_at, datetime('now')) WHERE id = ? AND user_id = ?")
      .run(Number(req.params.id), req.user.id);
    if (!changes) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  });

  return router;
}
