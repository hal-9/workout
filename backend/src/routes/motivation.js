import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { requireFeature } from '../features.js';
import { markMilestonesSeen, syncMilestones } from '../milestones.js';
import {
  acceptChallenge,
  challengeFor,
  challengeSchema,
  createChallenge,
  endChallenge,
  inviteTo,
  leaveChallenge,
  listChallenges,
} from '../challenges.js';
import { LOCATIONS, createTravel, listLocations, locationSchema, removeTravel, saveLocation, travelSchema } from '../travel.js';
import { scheduleView } from '../planV2Sessions.js';

export function motivationRouter(db) {
  const router = Router();
  router.use(requireAuth(db));
  const invalid = (res, error) => res.status(422).json({ error: 'validation failed', details: error.issues });
  const send = (res, { status, body }) => res.status(status).json(body);

  router.get('/milestones', (req, res) => res.json(syncMilestones(db, req.user.id)));
  router.post('/milestones/seen', (req, res) => {
    markMilestonesSeen(db, req.user.id);
    res.json({ ok: true });
  });

  // Schalter aus: nichts Neues, aber ansehen, verlassen und beenden geht weiter.
  const enabled = requireFeature('challenges');
  router.get('/challenges', (req, res) => res.json({ challenges: listChallenges(db, req.user.id) }));
  router.get('/challenges/:id', (req, res) => {
    const challenge = challengeFor(db, req.user.id, Number(req.params.id));
    if (!challenge) return res.status(404).json({ error: 'not found' });
    res.json(challenge);
  });
  router.post('/challenges', enabled, (req, res) => {
    const parsed = challengeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    send(res, createChallenge(db, req.user.id, parsed.data));
  });
  router.post('/challenges/:id/invite', enabled, (req, res) => {
    const parsed = z.object({ user_id: z.number().int().positive() }).strict().safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    send(res, inviteTo(db, req.user.id, Number(req.params.id), parsed.data.user_id));
  });
  router.post('/challenges/:id/accept', enabled, (req, res) => send(res, acceptChallenge(db, req.user.id, Number(req.params.id))));
  router.post('/challenges/:id/leave', (req, res) => send(res, leaveChallenge(db, req.user.id, Number(req.params.id))));
  router.post('/challenges/:id/end', (req, res) => send(res, endChallenge(db, req.user.id, Number(req.params.id))));

  router.get('/locations', (req, res) => res.json({ locations: listLocations(db, req.user.id) }));
  router.put('/locations/:kind', (req, res) => {
    if (!(req.params.kind in LOCATIONS)) return res.status(404).json({ error: 'not found' });
    const parsed = locationSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    res.json({ locations: saveLocation(db, req.user.id, req.params.kind, parsed.data.equipment) });
  });
  router.post('/plan/travel', (req, res) => {
    const parsed = travelSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    send(res, createTravel(db, req.user.id, parsed.data, scheduleView(db, req.user.id).active));
  });
  router.delete('/plan/travel/:id', (req, res) => {
    if (!removeTravel(db, req.user.id, Number(req.params.id))) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  });

  return router;
}
