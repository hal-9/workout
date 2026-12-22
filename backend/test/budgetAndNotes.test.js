import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import request from 'supertest';
import { setupTestApp } from './helpers.js';

const fixture = () => JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));

describe('Zeitbudget und Übungsnotizen', () => {
  let app;
  let db;
  let cookie;
  let other;
  let planId;
  const as = (c) => ({
    get: (url) => request(app).get(`/api${url}`).set('Cookie', c),
    post: (url, body) => request(app).post(`/api${url}`).set('Cookie', c).set('X-Plan-Schema', '2').send(body),
    put: (url, body) => request(app).put(`/api${url}`).set('Cookie', c).send(body),
    del: (url) => request(app).delete(`/api${url}`).set('Cookie', c),
  });
  const login = async (email, password) =>
    (await request(app).post('/api/login').send({ email, password })).headers['set-cookie'][0];
  const slot = () => ({ plan_id: planId, scheduled_date: '2027-01-11', day_key: 'kraft', mode: 'normal' });
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

  beforeEach(async () => {
    process.env.TEST_NOW = '2026-12-20T10:00:00Z';
    ({ app, db } = setupTestApp());
    cookie = await login('tuncay@example.com', 'password1');
    other = await login('fremde@example.com', 'password3');
    planId = (await as(cookie).post('/plan', fixture())).body.plan_id;
    process.env.TEST_NOW = '2027-01-11T09:00:00Z';
  });
  afterEach(() => delete process.env.TEST_NOW);

  const log = (id, exercise_id, set_number) =>
    as(cookie).post(`/sessions/${id}/sets`, { exercise_id, set_number, reps: 8, weight_kg: null, duration_s: null });

  it('Vorschau: identisch bei gleichem Eingang, schreibt nichts', async () => {
    const a = await as(cookie).post('/sessions/preview', { ...slot(), budget: 45 });
    const b = await as(cookie).post('/sessions/preview', { ...slot(), budget: 45 });
    expect(a.status).toBe(200);
    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({ fits: true, mode: 'normal' });
    expect(a.body.removed.length).toBeGreaterThan(0);
    expect(count('sessions')).toBe(0);
  });

  it('Start mit Budget: Server rechnet neu, Snapshot bleibt vollständig, 20 min = Kurzprogramm', async () => {
    const preview = (await as(cookie).post('/sessions/preview', { ...slot(), budget: 45 })).body;
    const res = await as(cookie).post('/sessions', { ...slot(), budget: 45 });
    expect(res.status).toBe(201);
    expect(res.body.adaptations.budget.removed).toEqual(preview.removed.map((r) => r.exercise_id));
    expect(res.body.resolved.exercises.map((e) => e.id)).toContain('steigung-a');

    process.env.TEST_NOW = '2027-01-12T09:00:00Z';
    const short = await as(cookie).post('/sessions', { ...slot(), scheduled_date: '2027-01-12', day_key: 'ausdauer', budget: 20 });
    expect(short.body.mode).toBe('short');
    expect(short.body.adaptations).toBeNull();
  });

  it('mitten im Training: neuer Satz nach der Vorschau → 409 mit neuer Vorschau, Satz bleibt', async () => {
    const id = (await as(cookie).post('/sessions', slot())).body.session_id;
    await log(id, 'liegestuetz-a', 1);
    const preview = (await as(cookie).post('/sessions/preview', { session_id: id, budget: 45 })).body;
    await log(id, 'dead-bug', 1);
    const stale = await as(cookie).post(`/sessions/${id}/budget`, { budget: 45, version: preview.version });
    expect(stale.status).toBe(409);
    expect(stale.body.preview.exercises.map((e) => e.id)).toContain('dead-bug');
    const ok = await as(cookie).post(`/sessions/${id}/budget`, { budget: 45, version: stale.body.preview.version });
    expect(ok.status).toBe(200);
    expect(count('set_logs')).toBe(2);
    // Undo
    const undo = await as(cookie).post(`/sessions/${id}/budget`, { budget: null, version: ok.body.preview.version });
    expect(undo.body.adaptations.budget).toBeUndefined();
  });

  it('gekürzte Einheit zählt als Termin und erzeugt keinen Rückschritt', async () => {
    const id = (await as(cookie).post('/sessions', { ...slot(), budget: 45 })).body.session_id;
    await log(id, 'liegestuetz-a', 1);
    await as(cookie).post(`/sessions/${id}/finish`, {});
    expect((await as(cookie).get('/plan/schedule')).body.active.done_this_week).toBe(1);
    expect((await as(cookie).get('/progression/proposals')).body.proposals ?? []).toEqual([]);
  });

  it('fremde Session, unbekanntes Budget und veralteter Plan', async () => {
    const id = (await as(cookie).post('/sessions', slot())).body.session_id;
    expect((await as(other).post('/sessions/preview', { session_id: id, budget: 45 })).status).toBe(404);
    expect((await as(other).post(`/sessions/${id}/budget`, { budget: 45, version: 'x' })).status).toBe(404);
    expect((await as(cookie).post('/sessions/preview', { session_id: id, budget: 17 })).status).toBe(422);
    await as(cookie).post(`/sessions/${id}/discard`);
    const edited = fixture();
    edited.name = 'Neu';
    await as(cookie).post(`/plan?revision_of=${planId}`, edited);
    const stale = await as(cookie).post('/sessions', { ...slot(), budget: 45 });
    expect(stale).toMatchObject({ status: 409, body: { error: 'plan changed' } });
    expect(count('sessions')).toBe(1);
  });

  it('Prioritäten: je Plan und Slot, überleben eine Revision, unbekannte Slots abgelehnt', async () => {
    expect((await as(cookie).get('/plan/priorities')).body.effective).toMatchObject({ goblet: 'A', 'steigung-a': 'B', 'brustdehnung-a': 'C' });
    expect((await as(cookie).put('/plan/priorities', { priorities: { tragen: 'C' } })).body.own).toEqual({ tragen: 'C' });
    expect((await as(cookie).put('/plan/priorities', { priorities: { quatsch: 'C' } })).status).toBe(422);
    const edited = fixture();
    edited.name = 'Neu';
    await as(cookie).post(`/plan?revision_of=${planId}`, edited);
    expect((await as(cookie).get('/plan/priorities')).body.own).toEqual({ tragen: 'C' });
    expect((await as(other).get('/plan/priorities')).status).toBe(404);
  });

  describe('Notizen', () => {
    it('je Übung und Ort, über Revisionen stabil, für andere unsichtbar', async () => {
      expect((await as(cookie).put('/exercise-notes/bank', { note: '  Bank Stufe 3 ' })).status).toBe(200);
      await as(cookie).put('/exercise-notes/bank', { note: 'Hotel: Boden', location: 'hotel' });
      await as(cookie).put('/exercise-notes/bandzug', { note: 'Variante' });
      const edited = fixture();
      edited.name = 'Neu';
      await as(cookie).post(`/plan?revision_of=${planId}`, edited);
      const notes = (await as(cookie).get('/exercise-notes')).body.notes;
      expect(notes.map((n) => [n.exercise_id, n.location, n.note])).toEqual([
        ['bandzug', '', 'Variante'],
        ['bank', '', 'Bank Stufe 3'],
        ['bank', 'hotel', 'Hotel: Boden'],
      ]);
      expect((await as(other).get('/exercise-notes')).body.notes).toEqual([]);
      expect((await as(cookie).get('/exercise-notes/bank')).body.notes).toHaveLength(2);
      await as(cookie).del('/exercise-notes/bank?location=hotel');
      expect((await as(cookie).get('/exercise-notes/bank')).body.notes).toHaveLength(1);
    });

    it('höchstens 1000 Zeichen, fremder Plan 404', async () => {
      expect((await as(cookie).put('/exercise-notes/bank', { note: 'x'.repeat(1001) })).status).toBe(422);
      expect((await as(cookie).put('/exercise-notes/bank', { note: ' ' })).status).toBe(422);
      expect((await as(other).put('/exercise-notes/bank', { note: 'x', revision_group: planId })).status).toBe(404);
    });
  });
});
