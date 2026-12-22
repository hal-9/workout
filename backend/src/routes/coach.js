import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { isIsoDate, weekdayOf } from 'shared';
import { requireAuth } from '../auth.js';
import { requireFeature } from '../features.js';
import { consentSchema, consents, saveConsents } from '../consents.js';
import { coachWeek, decisionSchema, requestWeekText, saveDecision } from '../coach.js';
import { draftNextBlock, nextBlockSchema } from '../nextBlock.js';

export function coachRouter(db) {
  const router = Router();
  router.use(requireAuth(db));
  const enabled = requireFeature('coaching');
  const invalid = (res, issues) => res.status(422).json({ error: 'validation failed', details: issues });
  const aiLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `u${req.user.id}`,
  });

  function monday(req, res, next) {
    if (isIsoDate(req.params.monday) && weekdayOf(req.params.monday) === 0) return next();
    invalid(res, [{ path: ['monday'], message: 'Montag erwartet' }]);
  }

  router.get('/coach/weeks/:monday', enabled, monday, (req, res) => {
    res.json(coachWeek(db, req.user.id, req.params.monday));
  });

  router.post('/coach/weeks/:monday/text', enabled, aiLimiter, monday, async (req, res) => {
    res.json(await requestWeekText(db, req.user.id, req.params.monday));
  });

  router.post('/coach/decisions', enabled, (req, res) => {
    const parsed = decisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    saveDecision(db, req.user.id, parsed.data);
    res.json({ ok: true });
  });

  // Widerruf muss immer gehen — auch bei abgeschaltetem Coaching.
  router.get('/coach/consents', (req, res) => res.json(consents(db, req.user.id)));
  router.put('/coach/consents', (req, res) => {
    const parsed = consentSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    res.json(saveConsents(db, req.user.id, parsed.data));
  });

  // Nur ein Entwurf: schreibt nichts, wird über POST /plan übernommen.
  router.post('/plan/next-block', enabled, (req, res) => {
    const parsed = nextBlockSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error.issues);
    const result = draftNextBlock(db, req.user.id, parsed.data);
    res.status(result.status).json(result.body);
  });

  return router;
}
