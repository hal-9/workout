import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import request from 'supertest';
import { scheduleAt } from 'shared';
import { setupTestApp } from './helpers.js';

const fixture = () => JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));
const setNow = (iso) => (process.env.TEST_NOW = iso);

describe('Zeitplan und Pausen', () => {
  let app;
  let db;
  let cookie;
  let other;
  const as = (c) => ({
    get: (url) => request(app).get(`/api${url}`).set('Cookie', c),
    post: (url, body) => request(app).post(`/api${url}`).set('Cookie', c).set('X-Plan-Schema', '2').send(body),
    del: (url) => request(app).delete(`/api${url}`).set('Cookie', c),
  });
  const login = async (email, password) =>
    (await request(app).post('/api/login').send({ email, password })).headers['set-cookie'][0];
  const view = async () => (await as(cookie).get('/plan/schedule')).body.active;
  let planId;

  beforeEach(async () => {
    setNow('2026-12-20T10:00:00Z');
    ({ app, db } = setupTestApp());
    cookie = await login('tuncay@example.com', 'password1');
    other = await login('fremde@example.com', 'password3');
    planId = (await as(cookie).post('/plan', fixture())).body.plan_id;
    db.prepare("UPDATE plans SET created_at = '2026-12-20 10:00:00'").run();
  });
  afterEach(() => delete process.env.TEST_NOW);

  async function train(date, dayKey, mode = 'normal') {
    const res = await as(cookie).post('/sessions', { plan_id: planId, scheduled_date: date, day_key: dayKey, mode });
    expect(res.status).toBe(201);
    await as(cookie).post(`/sessions/${res.body.session_id}/finish`, {});
    return res.body.session_id;
  }

  it('Di 29.12. ohne Sessions: nächster Termin ist Dienstag, Montag bleibt offen erreichbar', async () => {
    setNow('2026-12-29T11:00:00Z');
    const v = await view();
    expect(v.next_slot).toMatchObject({ date: '2026-12-29', day_key: 'ausdauer' });
    expect(v.week_slots[0]).toMatchObject({ date: '2026-12-28', status: 'open' });
  });

  it('Start genau 27.12. 23:00 UTC, Jahreswechsel, Woche 12, Planende', async () => {
    setNow('2026-12-27T22:59:59Z');
    expect((await as(cookie).get('/plan/schedule')).body.pending).not.toBeNull();
    setNow('2026-12-27T23:00:00Z');
    expect(await view()).toMatchObject({ status: 'running', week: 1, today: '2026-12-28' });
    setNow('2026-12-31T23:30:00Z');
    expect(await view()).toMatchObject({ today: '2027-01-01', week: 1 });
    setNow('2027-03-21T22:30:00Z');
    expect(await view()).toMatchObject({ today: '2027-03-21', week: 12 });
    // Client-Ableitung aus dem Cache: nach Planende kein Termin mehr, alles Offene verpasst.
    const after = scheduleAt(await view(), '2027-03-22');
    expect(after).toMatchObject({ status: 'finished', next_slot: null });
    expect(after.slots.every((s) => s.status === 'missed')).toBe(true);
  });

  it('offline gecachter Stand rechnet am nächsten Tag weiter, erledigt bleibt erledigt', async () => {
    setNow('2026-12-28T09:00:00Z');
    await train('2026-12-28', 'kraft');
    const cached = await view();
    expect(scheduleAt(cached, '2026-12-29').next_slot.day_key).toBe('ausdauer');
    expect(scheduleAt(cached, '2027-01-04').slots.slice(0, 5).map((s) => s.status)).toEqual(['done', 'missed', 'missed', 'missed', 'open']);
  });

  it('Nachholen zählt zum geplanten Termin, finished_at bleibt getrennt', async () => {
    setNow('2026-12-30T09:00:00Z');
    await train('2026-12-28', 'kraft');
    const slot = (await view()).week_slots[0];
    expect(slot).toMatchObject({ date: '2026-12-28', status: 'done' });
    expect(slot.finished_at).toBeTruthy();
  });

  it('spätere Revision schreibt vergangene Wochen nicht um', async () => {
    setNow('2027-01-05T09:00:00Z');
    const changed = fixture();
    changed.days[0].weekday = 'wed';
    changed.days[0].name = 'Neu';
    const res = await as(cookie).post(`/plan?revision_of=${planId}`, changed);
    expect(res.status).toBe(201);
    db.prepare("UPDATE plans SET created_at = '2027-01-05 09:00:00' WHERE id = ?").run(res.body.plan_id);
    const { slots } = await view();
    expect(slots.filter((s) => s.week === 1 && s.day_key === 'kraft')).toMatchObject([{ date: '2026-12-28', name: 'Ganzkörper A' }]);
    expect(slots.filter((s) => s.week === 2 && s.day_key === 'kraft')).toMatchObject([{ date: '2027-01-06', name: 'Neu' }]);
    expect(slots).toHaveLength(48);
  });

  it('erledigter Termin überlebt das Verschieben seines Tages in derselben Woche', async () => {
    setNow('2026-12-28T09:00:00Z');
    await train('2026-12-28', 'kraft');
    const changed = fixture();
    changed.days[0].weekday = 'wed';
    const res = await as(cookie).post(`/plan?revision_of=${planId}`, changed);
    db.prepare("UPDATE plans SET created_at = '2026-12-28 10:00:00' WHERE id = ?").run(res.body.plan_id);
    const v = await view();
    expect(v).toMatchObject({ done_this_week: 1, planned_this_week: 4 });
    expect(v.week_slots.filter((s) => s.day_key === 'kraft')).toHaveLength(1);
  });

  it('GET /plan/slots: nur belegte Termine, nichts vor dem Start, nichts Fremdes', async () => {
    setNow('2027-01-05T09:00:00Z');
    const before = await as(cookie).get('/plan/slots?from=2026-12-14&to=2026-12-27');
    expect(before.body.slots).toEqual([]);
    const week = await as(cookie).get('/plan/slots?from=2026-12-28&to=2027-01-03');
    expect(week.body.slots.map((s) => s.status)).toEqual(['missed', 'missed', 'missed', 'missed']);
    expect((await as(other).get('/plan/slots?from=2026-12-28&to=2027-01-03')).body.slots).toEqual([]);
    expect((await as(cookie).get('/plan/slots?from=2027-02-31&to=2027-03-01')).status).toBe(422);
  });

  describe('Pausen', () => {
    it('Vorschau schreibt nichts; Pause nimmt offene Termine aus Soll, Enddatum bleibt', async () => {
      setNow('2026-12-29T09:00:00Z');
      await train('2026-12-28', 'kraft');
      const range = { from_date: '2026-12-28', to_date: '2027-01-10', reason: 'krank' };
      const preview = await as(cookie).post('/plan/pauses', { ...range, preview: true });
      expect(preview.status).toBe(200);
      expect(preview.body.affected).toHaveLength(7);
      expect(preview.body.protected.map((s) => s.day_key)).toEqual(['kraft']);
      expect(preview.body.next_slot.date).toBe('2027-01-11');
      expect((await view()).pauses).toEqual([]);

      expect((await as(cookie).post('/plan/pauses', range)).status).toBe(201);
      const v = await view();
      expect(v).toMatchObject({ done_this_week: 1, planned_this_week: 1, end_date: '2027-03-21', week_paused: false });
      expect(v.slots.filter((s) => s.status === 'paused')).toHaveLength(7);
      const start = await as(cookie).post('/sessions', { plan_id: planId, scheduled_date: '2026-12-29', day_key: 'ausdauer' });
      expect(start).toMatchObject({ status: 409, body: { error: 'slot paused' } });
      setNow('2027-01-05T09:00:00Z');
      expect(await view()).toMatchObject({ week: 2, week_paused: true, planned_this_week: 0 });
    });

    it('laufende Einheit bleibt trotz Pause abschließbar', async () => {
      setNow('2026-12-29T09:00:00Z');
      const body = { plan_id: planId, scheduled_date: '2026-12-29', day_key: 'ausdauer' };
      const { body: s } = await as(cookie).post('/sessions', body);
      await as(cookie).post('/plan/pauses', { from_date: '2026-12-29', to_date: '2026-12-31' });
      expect((await as(cookie).post('/sessions', body)).body.session_id).toBe(s.session_id);
      expect((await as(cookie).post(`/sessions/${s.session_id}/finish`, {})).status).toBe(200);
      expect((await view()).done_this_week).toBe(1);
    });

    it('Überlappung, verdrehte und unechte Daten, Bereich außerhalb des Plans ablehnen', async () => {
      setNow('2026-12-29T09:00:00Z');
      await as(cookie).post('/plan/pauses', { from_date: '2026-12-30', to_date: '2026-12-31' });
      const post = async (from_date, to_date) => (await as(cookie).post('/plan/pauses', { from_date, to_date })).status;
      expect(await post('2026-12-31', '2027-01-02')).toBe(409);
      expect(await post('2027-01-03', '2027-01-02')).toBe(422);
      expect(await post('2027-02-28', '2027-02-29')).toBe(422);
      expect(await post('2027-05-01', '2027-05-02')).toBe(422);
    });

    it('vorzeitig beenden lässt Krankheitstage pausiert, löschen öffnet alles; fremde Pause ist 404', async () => {
      setNow('2026-12-31T09:00:00Z');
      const { body } = await as(cookie).post('/plan/pauses', { from_date: '2026-12-28', to_date: '2027-01-10' });
      expect((await as(other).del(`/plan/pauses/${body.id}`)).status).toBe(404);
      await as(cookie).del(`/plan/pauses/${body.id}?end_early=1`);
      const v = await view();
      expect(v.week_slots.map((s) => s.status)).toEqual(['paused', 'paused', 'open', 'open']);
      await as(cookie).del(`/plan/pauses/${body.id}`);
      expect((await view()).week_slots.map((s) => s.status)).toEqual(['open', 'open', 'open', 'open']);
    });
  });
});
