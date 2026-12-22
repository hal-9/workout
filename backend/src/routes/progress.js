import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { isIsoDate, weekdayOf } from 'shared';
import { buildProgressForUser, buildProgressSummaryForUser } from '../progress.js';
import { archiveGoal, goalSchema, listGoals, saveGoal } from '../goals.js';
import { checkpointSchema, checkpointView, saveCheckpoint } from '../checkpoints.js';
import { TREND_RANGES, buildTrends, buildWeekReport } from '../weekReport.js';
import { todayLocal } from '../planSchedule.js';

export function progressRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/progress', (req, res) => {
    const progress = buildProgressForUser(db, req.user.id);
    if (!progress) {
      return res.status(404).json({ error: 'no active plan' });
    }
    res.json(progress);
  });

  router.get('/progress/summary', (req, res) => {
    const summary = buildProgressSummaryForUser(db, req.user.id);
    if (!summary) {
      return res.status(404).json({ error: 'no active plan' });
    }
    res.json(summary);
  });

  router.get('/progress/trends', (req, res) => {
    const range = req.query.range ?? '30d';
    if (!TREND_RANGES.includes(range)) return res.status(422).json({ error: 'validation failed', details: [{ path: ['range'] }] });
    const trends = buildTrends(db, req.user.id, range);
    if (!trends) return res.status(404).json({ error: 'no active plan' });
    res.json(trends);
  });

  router.get('/progress/weeks/:monday', (req, res) => {
    const { monday } = req.params;
    if (!isIsoDate(monday) || weekdayOf(monday) !== 0) {
      return res.status(422).json({ error: 'validation failed', details: [{ path: ['monday'], message: 'Montag erwartet' }] });
    }
    res.json(buildWeekReport(db, req.user.id, monday));
  });

  router.get('/goals', (req, res) => {
    res.json({ goals: listGoals(db, req.user.id) });
  });

  router.put('/goals', (req, res) => {
    const parsed = goalSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    res.json({ goals: saveGoal(db, req.user.id, parsed.data) });
  });

  router.delete('/goals/:id', (req, res) => {
    if (!archiveGoal(db, req.user.id, Number(req.params.id), todayLocal())) return res.status(404).json({ error: 'not found' });
    res.json({ goals: listGoals(db, req.user.id) });
  });

  router.get('/plan/checkpoints', (req, res) => {
    const view = checkpointView(db, req.user.id);
    if (!view) return res.status(404).json({ error: 'no active plan' });
    res.json(view);
  });

  router.put('/plan/checkpoints/:week', (req, res) => {
    const parsed = checkpointSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    const result = saveCheckpoint(db, req.user.id, Number(req.params.week), parsed.data);
    res.status(result.status).json(result.body);
  });

  return router;
}
