import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { buildWrappedForUser, buildYearForUser, isMonthKey, isYearKey, markWrappedSeen, wrappedStatus } from '../wrapped.js';

export function wrappedRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  // Speist den Banner auf Heute: Rückblick des Vormonats, falls dort trainiert wurde.
  router.get('/wrapped/latest', (req, res) => {
    res.json(wrappedStatus(db, req.user.id));
  });

  router.get('/wrapped', (req, res) => {
    if (req.query.year !== undefined) {
      if (!isYearKey(req.query.year)) {
        return res.status(422).json({ error: 'validation failed', details: 'year must be YYYY' });
      }
      return res.json(buildYearForUser(db, req.user.id, req.query.year));
    }
    const month = req.query.month;
    if (!isMonthKey(month)) {
      return res.status(422).json({ error: 'validation failed', details: 'month must be YYYY-MM' });
    }
    res.json(buildWrappedForUser(db, req.user.id, month));
  });

  router.post('/wrapped/:month/seen', (req, res) => {
    const month = req.params.month;
    if (!isMonthKey(month)) {
      return res.status(422).json({ error: 'validation failed', details: 'month must be YYYY-MM' });
    }
    markWrappedSeen(db, req.user.id, month);
    res.json({ ok: true });
  });

  return router;
}
