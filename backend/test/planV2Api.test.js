import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { setupTestApp } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureText = fs.readFileSync(path.join(here, 'fixtures/foundation.v2.json'), 'utf8');
const corpus = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/planV2Corpus.json'), 'utf8')).cases;
const fixture = () => JSON.parse(fixtureText);
const V2 = { 'X-Plan-Schema': '2' };

function v1Plan() {
  return {
    schema_version: 1,
    name: 'Alt',
    days: [
      {
        key: 'kraft',
        name: 'Alt-Kraft',
        focus: '',
        exercises: [
          { id: 'pu', name: 'Liegestütze', muscle: 'Brust', type: 'bw', sets: 3, target_reps: '8-12', target_seconds: null, default_weight_kg: null, cue: '', video_query: '' },
        ],
      },
    ],
  };
}

function setNow(iso) {
  process.env.TEST_NOW = iso;
}

async function login(app, email = 'tuncay@example.com', password = 'password1') {
  const res = await request(app).post('/api/login').send({ email, password });
  return res.headers['set-cookie'][0];
}

function mutate(plan, dotted, value) {
  const keys = dotted.split('.');
  let at = plan;
  for (const k of keys.slice(0, -1)) at = at[/^\d+$/.test(k) ? Number(k) : k];
  const last = keys[keys.length - 1];
  at[/^\d+$/.test(last) && Array.isArray(at) ? Number(last) : last] = value;
  return plan;
}

describe('Plan v2 über die API', () => {
  let app;
  let db;
  let cookie;
  const post = (url, body) => request(app).post(url).set('Cookie', cookie).set(V2).send(body);
  const get = (url) => request(app).get(url).set('Cookie', cookie);

  beforeEach(async () => {
    setNow('2026-12-20T10:00:00Z');
    ({ app, db } = setupTestApp());
    cookie = await login(app);
  });
  afterEach(() => {
    delete process.env.TEST_NOW;
    delete process.env.PLAN_V2_WRITES;
  });

  async function importAndStart(now = '2026-12-28T08:00:00Z') {
    const imported = await post('/api/plan', fixture());
    setNow(now);
    return imported.body.plan_id;
  }

  async function start(planId, date, dayKey, extra = {}) {
    return post('/api/sessions', { plan_id: planId, scheduled_date: date, day_key: dayKey, ...extra });
  }

  async function logSet(sessionId, body) {
    return post(`/api/sessions/${sessionId}/sets`, { reps: null, weight_kg: null, duration_s: null, ...body });
  }

  describe('Import, Vormerkung und Wechsel', () => {
    it('Golden Fixture: vormerken, Export tief gleich, alter Plan bleibt aktiv bis zur Fälligkeit', async () => {
      const old = await post('/api/plan', v1Plan());
      expect(old.status).toBe(201);

      const res = await post('/api/plan', fixture());
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ state: 'pending', start_date: '2026-12-28' });

      expect((await get('/api/plan')).body.plan_id).toBe(old.body.plan_id);
      const schedule = (await get('/api/plan/schedule')).body;
      expect(schedule.active).toBe(null);
      expect(schedule.pending).toMatchObject({ plan_id: res.body.plan_id, slots_count: 48, days_until_start: 8 });

      const exported = await get(`/api/plan/export?plan_id=${res.body.plan_id}`);
      expect(exported.body).toEqual(JSON.parse(fixtureText));

      setNow('2026-12-27T22:59:59Z');
      expect((await get('/api/plan')).body.plan_id).toBe(old.body.plan_id);
      setNow('2026-12-27T23:00:00Z');
      const now = await get('/api/plan');
      expect(now.body.plan_id).toBe(res.body.plan_id);
      expect(now.body.schema_version).toBe(2);
      expect(db.prepare('SELECT COUNT(*) AS n FROM plans WHERE active = 1').get().n).toBe(1);
      const view = (await get('/api/plan/schedule')).body.active;
      expect(view).toMatchObject({ week: 1, status: 'running', done_this_week: 0, planned_this_week: 4 });
      expect(view.next_slot).toMatchObject({ date: '2026-12-28', day_key: 'kraft' });
      expect(view.checkpoints.map((c) => c.date)).toEqual(['2027-01-24', '2027-02-21', '2027-03-21']);
    });

    it('identischer Retry ist idempotent, zweite Vormerkung 409, bewusstes Ersetzen', async () => {
      const first = await post('/api/plan', fixture());
      const retry = await post('/api/plan', fixture());
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ plan_id: first.body.plan_id, idempotent: true });

      const other = mutate(fixture(), 'name', 'Anderer Plan');
      const conflict = await post('/api/plan', other);
      expect(conflict.status).toBe(409);
      expect(conflict.body.pending.plan_id).toBe(first.body.plan_id);

      const replaced = await post('/api/plan?replace=1', other);
      expect(replaced.status).toBe(201);
      expect((await get('/api/plan/schedule')).body.pending.plan_id).toBe(replaced.body.plan_id);
      expect(db.prepare('SELECT state FROM plan_schedules WHERE plan_id = ?').get(first.body.plan_id).state).toBe('cancelled');
    });

    it('alle Negativfälle → 422 mit Pfad, keine Teilschreibvorgänge', async () => {
      for (const c of corpus.filter((x) => !x.valid)) {
        const res = await post('/api/plan', mutate(fixture(), c.path, c.value));
        expect(res.status, c.path).toBe(422);
        expect(res.body.details.length).toBeGreaterThan(0);
      }
      expect(db.prepare('SELECT COUNT(*) AS n FROM plans').get().n).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM plan_schedules').get().n).toBe(0);
    });

    it('abgelaufener Zeitraum → 422; Plan läuft schon → sofort aktiv', async () => {
      setNow('2027-03-22T10:00:00Z');
      expect((await post('/api/plan', fixture())).status).toBe(422);
      setNow('2027-01-05T10:00:00Z');
      const res = await post('/api/plan', fixture());
      expect(res.body.state).toBe('active');
      expect((await get('/api/plan/schedule')).body.active.week).toBe(2);
    });

    it('nach Woche 12 nur noch Historie: abgeschlossen, kein Start, kein Reaktivieren', async () => {
      const planId = await importAndStart('2027-03-22T08:00:00Z');
      const view = (await get('/api/plan/schedule')).body.active;
      expect(view.status).toBe('finished');
      expect(view.state).toBe('finished');
      expect((await start(planId, '2027-03-20', 'athletik')).status).toBe(409);
    });

    it('alter Client darf v2 nicht auf v1 zurückschreiben; neuer Client darf v1 importieren', async () => {
      await post('/api/plan', fixture());
      const old = await request(app).post('/api/plan').set('Cookie', cookie).send(v1Plan());
      expect(old.status).toBe(409);
      expect(old.body.error).toBe('client outdated');
      expect((await post('/api/plan', v1Plan())).status).toBe(201);
    });

    it('Feature-Flag aus: v2-Schreibzugriff gesperrt, Daten bleiben lesbar', async () => {
      const planId = await importAndStart();
      process.env.PLAN_V2_WRITES = 'off';
      expect((await post('/api/plan', mutate(fixture(), 'name', 'Neu'))).status).toBe(503);
      expect((await get('/api/plan')).body.plan_id).toBe(planId);
    });
  });

  describe('Sessions je Termin', () => {
    it('Montag Woche 1: zwei Sätze, Snapshot vom Server; Woche 3: drei', async () => {
      const planId = await importAndStart();
      const res = await start(planId, '2026-12-28', 'kraft');
      expect(res.status).toBe(201);
      expect(res.body.resolved.exercises.find((e) => e.id === 'liegestuetz-a').sets).toBe(2);
      expect(res.body.resolved.week).toBe(1);
      expect(res.body).toMatchObject({ mode: 'normal', scheduled_date: '2026-12-28', plan_id: planId });

      setNow('2027-01-11T08:00:00Z');
      const w3 = await start(planId, '2027-01-11', 'kraft');
      expect(w3.body.resolved.exercises.find((e) => e.id === 'liegestuetz-a').sets).toBe(3);
    });

    it('vor Start, falsche Woche, unbekannter Tag, fremder Plan', async () => {
      const planId = (await post('/api/plan', fixture())).body.plan_id;
      expect((await start(planId, '2026-12-28', 'kraft')).status).toBe(409);
      setNow('2026-12-29T08:00:00Z');
      expect((await start(planId, '2027-01-04', 'kraft')).status).toBe(409);
      expect((await start(planId, '2026-12-28', 'gibtsnicht')).status).toBe(422);
      expect((await start(planId, '2026-12-30', 'kraft')).status).toBe(422);

      const other = await login(app, 'partnerin@example.com', 'password2');
      const foreign = await request(app)
        .post('/api/sessions')
        .set('Cookie', other)
        .send({ plan_id: planId, scheduled_date: '2026-12-28', day_key: 'kraft' });
      expect(foreign.status).toBe(409); // Partnerin hat keinen aktiven Plan
      await request(app).post('/api/plan').set('Cookie', other).set(V2).send(mutate(fixture(), 'name', 'Ihrer'));
      const foreign2 = await request(app)
        .post('/api/sessions')
        .set('Cookie', other)
        .send({ plan_id: planId, scheduled_date: '2026-12-28', day_key: 'kraft' });
      expect(foreign2.status).toBe(404);
    });

    it('vorziehen/nachholen innerhalb der Woche; geplantes Datum ≠ Startzeit', async () => {
      const planId = await importAndStart('2026-12-31T08:00:00Z');
      const res = await start(planId, '2026-12-28', 'kraft');
      expect(res.status).toBe(201);
      const row = db.prepare('SELECT scheduled_date, training_week, started_at FROM sessions WHERE id = ?').get(res.body.session_id);
      expect(row.scheduled_date).toBe('2026-12-28');
      expect(row.training_week).toBe(1);
      expect(row.started_at.slice(0, 10)).not.toBe('2026-12-28');
      expect((await start(planId, '2027-01-02', 'athletik')).status).toBe(201);
    });

    it('zwei parallele Starts ergeben eine Session; Retry mit client_request_id', async () => {
      const planId = await importAndStart();
      const [a, b] = await Promise.all([
        start(planId, '2026-12-28', 'kraft', { client_request_id: 'req-aaaaaaaa' }),
        start(planId, '2026-12-28', 'kraft', { client_request_id: 'req-bbbbbbbb' }),
      ]);
      expect(a.body.session_id).toBe(b.body.session_id);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n).toBe(1);
      const retry = await start(planId, '2026-12-28', 'kraft', { client_request_id: 'req-aaaaaaaa' });
      expect(retry.body.session_id).toBe(a.body.session_id);
      expect(retry.body.resumed).toBe(true);
    });

    it('erledigter Termin → 409; verworfener Versuch blockiert nicht', async () => {
      const planId = await importAndStart();
      const first = await start(planId, '2026-12-28', 'kraft');
      await post(`/api/sessions/${first.body.session_id}/discard`, {});
      const second = await start(planId, '2026-12-28', 'kraft');
      expect(second.status).toBe(201);
      await logSet(second.body.session_id, { exercise_id: 'liegestuetz-a', set_number: 1, reps: 8 });
      await post(`/api/sessions/${second.body.session_id}/finish`, {});
      expect((await start(planId, '2026-12-28', 'kraft')).status).toBe(409);
      const view = (await get('/api/plan/schedule')).body.active;
      expect(view.done_this_week).toBe(1);
      expect(view.next_slot.day_key).toBe('ausdauer');
    });

    it('Donnerstag Bandzug: eigene ID, keine Vermischung mit Klimmzügen; Tausch nur ohne Logs', async () => {
      const planId = await importAndStart('2026-12-31T08:00:00Z');
      const res = await start(planId, '2026-12-31', 'ruecken', { alternatives: ['klimmzug-b'] });
      const band = res.body.resolved.exercises[1];
      expect(band).toMatchObject({ id: 'bandzug', slot_id: 'klimmzug-b' });
      const sid = res.body.session_id;
      expect((await logSet(sid, { exercise_id: 'klimmzug-b', set_number: 1, reps: 5 })).status).toBe(422);
      expect((await logSet(sid, { exercise_id: 'bandzug', set_number: 1, reps: 10, band_label: 'grün' })).status).toBe(200);
      const back = await post(`/api/sessions/${sid}/resolve`, { alternatives: [] });
      expect(back.status).toBe(409);
      expect((await get('/api/plan/schedule')).body.active.user_state.alternatives).toEqual(['klimmzug-b']);
      // Andere Session-Übungen: andere Plantage sind fremd.
      expect((await logSet(sid, { exercise_id: 'goblet', set_number: 1, reps: 10, weight_kg: 10 })).status).toBe(422);
    });

    it('Moduswechsel vor dem ersten Log; danach gesperrt', async () => {
      const planId = await importAndStart('2027-01-02T08:00:00Z');
      const res = await start(planId, '2027-01-02', 'athletik');
      const sid = res.body.session_id;
      const light = await post(`/api/sessions/${sid}/resolve`, { mode: 'light' });
      expect(light.status).toBe(200);
      expect(light.body.resolved.exercises.some((e) => e.rule === 'interval')).toBe(false);
      await logSet(sid, { exercise_id: 'aufstehen', set_number: 1, reps: 6 });
      expect((await post(`/api/sessions/${sid}/resolve`, { mode: 'normal' })).status).toBe(409);
    });

    it('Dienstag short: fünf Übungen, ein Konsistenzpunkt, keine Rekorde aus Kurz-IDs', async () => {
      const planId = await importAndStart('2026-12-29T08:00:00Z');
      const res = await start(planId, '2026-12-29', 'ausdauer', { mode: 'short' });
      expect(res.body.resolved.exercises).toHaveLength(5);
      const sid = res.body.session_id;
      await logSet(sid, { exercise_id: 'kurz-goblet', set_number: 1, reps: 10, weight_kg: 10 });
      const fin = await post(`/api/sessions/${sid}/finish`, {});
      expect(fin.body.new_records).toEqual([]);
      const view = (await get('/api/plan/schedule')).body.active;
      expect(view.week_slots.find((s) => s.day_key === 'ausdauer')).toMatchObject({ status: 'done', mode: 'short' });
      expect(view.done_this_week).toBe(1);
      const stats = (await get('/api/stats')).body;
      expect(stats.records.some((r) => r.exercise_id === 'kurz-goblet')).toBe(false);
    });

    it('Intervall: Fortschritt mit seq, Pause/Resume, Abschluss bestätigt die Stufe', async () => {
      const planId = await importAndStart('2026-12-29T08:00:00Z');
      const res = await start(planId, '2026-12-29', 'ausdauer');
      const sid = res.body.session_id;
      const tick = (seq, extra) =>
        post(`/api/sessions/${sid}/interval`, {
          exercise_id: 'laufen',
          event_id: `evt-${seq}-xxxxx`,
          seq,
          status: 'running',
          segment: 'work',
          round: 1,
          remaining_s: 240,
          ends_at: '2026-12-29T08:04:00.000Z',
          elapsed_s: 0,
          ...extra,
        });
      await tick(1);
      await tick(3, { status: 'paused', remaining_s: 100, ends_at: null, elapsed_s: 140 });
      const stale = await tick(2, { remaining_s: 200 });
      expect(stale.body.progress).toMatchObject({ seq: 3, status: 'paused', remaining_s: 100 });
      const resumed = await start(planId, '2026-12-29', 'ausdauer');
      expect(resumed.body.interval_progress[0]).toMatchObject({ status: 'paused', remaining_s: 100 });
      expect((await post(`/api/sessions/${sid}/interval`, { exercise_id: 'balance', event_id: 'evt-x-xxxxxx', seq: 9, status: 'done', segment: 'done', round: 1, remaining_s: 0, ends_at: null, elapsed_s: 1 })).status).toBe(422);

      await tick(4, { status: 'done', segment: 'done', round: 5, remaining_s: 0, ends_at: null, elapsed_s: 1800, distance_m: 4200 });
      await logSet(sid, { exercise_id: 'laufen', set_number: 1, duration_s: 1800, distance_m: 4200 });
      await post(`/api/sessions/${sid}/finish`, {});
      expect((await get('/api/plan/schedule')).body.active.user_state.interval_stages).toEqual({ lauf: 0 });
    });

    it('abgebrochene Stufe wird nicht bestätigt; nach Pause kein automatischer Sprung', async () => {
      const planId = await importAndStart('2026-12-29T08:00:00Z');
      const w1 = await start(planId, '2026-12-29', 'ausdauer');
      await post(`/api/sessions/${w1.body.session_id}/interval`, {
        exercise_id: 'laufen', event_id: 'evt-done-xxx', seq: 1, status: 'done', segment: 'done', round: 5, remaining_s: 0, ends_at: null, elapsed_s: 1800,
      });
      await post(`/api/sessions/${w1.body.session_id}/finish`, {});
      // Woche 2–4 ausgelassen; Woche 5 hätte Stufe 2, bestätigt ist 0 → höchstens Stufe 1.
      setNow('2027-01-26T08:00:00Z');
      const w5 = await start(planId, '2027-01-26', 'ausdauer');
      expect(w5.body.resolved.exercises[1].interval_stage).toMatchObject({ index: 1, rounds: 4, work_seconds: 360 });
      await post(`/api/sessions/${w5.body.session_id}/interval`, {
        exercise_id: 'laufen', event_id: 'evt-abort-xx', seq: 1, status: 'aborted', segment: 'work', round: 2, remaining_s: 100, ends_at: null, elapsed_s: 700,
      });
      await post(`/api/sessions/${w5.body.session_id}/finish`, {});
      expect((await get('/api/plan/schedule')).body.active.user_state.interval_stages).toEqual({ lauf: 0 });
    });
  });

  describe('Progression v2', () => {
    async function finishedSession(planId, date, dayKey, sets, rir = {}) {
      setNow(`${date}T08:00:00Z`);
      const res = await start(planId, date, dayKey);
      const sid = res.body.session_id;
      for (const s of sets) await logSet(sid, s);
      for (const [exercise_id, value] of Object.entries(rir)) {
        await post(`/api/sessions/${sid}/rpe`, { exercise_id, rpe: null, rir: value });
      }
      await post(`/api/sessions/${sid}/finish`, {});
      return sid;
    }

    const bank = (reps, kg = 15) => [1, 2].map((n) => ({ exercise_id: 'bank', set_number: n, reps, weight_kg: kg }));

    it('double: oberes Ende + RIR → nächstes Gewicht; RIR null blockiert, RIR 0 nicht', async () => {
      const planId = await importAndStart();
      const goblet = [1, 2].map((n) => ({ exercise_id: 'goblet', set_number: n, reps: 15, weight_kg: 10 }));
      await finishedSession(planId, '2026-12-28', 'kraft', [...goblet, ...bank(12)], { bank: 0 });
      let proposals = (await get('/api/progression/proposals')).body.proposals;
      // goblet ohne RIR → keine Empfehlung; bank RIR 0 < Ziel 3 → keine.
      expect(proposals.map((p) => p.exercise_id)).toEqual([]);
      expect(db.prepare("SELECT rir FROM exercise_rpe WHERE exercise_id = 'bank'").get().rir).toBe(0);

      await finishedSession(planId, '2027-01-04', 'kraft', goblet, { goblet: 3 });
      proposals = (await get('/api/progression/proposals')).body.proposals;
      const p = proposals.find((x) => x.exercise_id === 'goblet');
      expect(p).toMatchObject({ kind: 'weight', from: 10, to: 15, big_jump: true, apply: true });

      const applied = await post('/api/progression/apply', { exercise_ids: ['goblet'] });
      expect(applied.status).toBe(201);
      const plan = (await get('/api/plan')).body;
      expect(plan.days[0].exercises.find((e) => e.id === 'goblet').default_weight_kg).toBe(15);
      expect((await get('/api/plan/schedule')).body.active.revision_group).toBe(planId);
    });

    it('bei 15 kg kein erfundenes 17,5 kg — Hinweis ohne Übernahme', async () => {
      const planId = await importAndStart();
      await finishedSession(planId, '2026-12-28', 'kraft', bank(12), { bank: 3 });
      const p = (await get('/api/progression/proposals')).body.proposals.find((x) => x.exercise_id === 'bank');
      expect(p).toMatchObject({ kind: 'manual', apply: false });
      expect((await post('/api/progression/apply', { exercise_ids: ['bank'] })).status).toBe(409);
    });

    it('Tragen: 10 kg, 30 s je Seite; nur eine Seite → keine Steigerung, beide → +5 s', async () => {
      const planId = await importAndStart('2027-01-02T08:00:00Z');
      const side = (n) => ({ exercise_id: 'koffer', set_number: n, duration_s: 30, load_kg: 10 });
      await finishedSession(planId, '2027-01-02', 'athletik', [side(1), side(3)]);
      expect((await get('/api/progression/proposals')).body.proposals.find((p) => p.exercise_id === 'koffer')).toBeUndefined();
      await finishedSession(planId, '2027-01-09', 'athletik', [1, 2, 3, 4].map(side));
      const p = (await get('/api/progression/proposals')).body.proposals.find((x) => x.exercise_id === 'koffer');
      expect(p).toMatchObject({ kind: 'duration', from: 30, to: 35 });
      const row = db.prepare("SELECT load_kg, weight_kg FROM set_logs WHERE exercise_id = 'koffer' LIMIT 1").get();
      expect(row).toEqual({ load_kg: 10, weight_kg: null });
    });

    it('light-Einheiten lösen keine Steigerung aus', async () => {
      const planId = await importAndStart();
      setNow('2026-12-28T08:00:00Z');
      const res = await start(planId, '2026-12-28', 'kraft', { mode: 'light' });
      expect(res.body.resolved.exercises.find((e) => e.id === 'goblet')).toMatchObject({ sets: 1, rir_target: [3, 4] });
      await logSet(res.body.session_id, { exercise_id: 'goblet', set_number: 1, reps: 15, weight_kg: 10 });
      await post(`/api/sessions/${res.body.session_id}/rpe`, { exercise_id: 'goblet', rpe: null, rir: 4 });
      await post(`/api/sessions/${res.body.session_id}/finish`, {});
      expect((await get('/api/progression/proposals')).body.proposals).toEqual([]);
    });
  });

  describe('Revisionen', () => {
    it('Edit → neue Revision; begonnene Session behält ihren Snapshot', async () => {
      const planId = await importAndStart();
      const s = await start(planId, '2026-12-28', 'kraft');
      const before = db.prepare('SELECT resolved_json FROM sessions WHERE id = ?').get(s.body.session_id).resolved_json;

      const edited = mutate(fixture(), 'days.0.exercises.2.default_weight_kg', 15);
      const res = await post(`/api/plan?revision_of=${planId}`, edited);
      expect(res.status).toBe(201);
      expect(res.body.state).toBe('active');
      expect((await get('/api/plan')).body.plan_id).toBe(res.body.plan_id);
      const after = db.prepare('SELECT resolved_json FROM sessions WHERE id = ?').get(s.body.session_id).resolved_json;
      expect(after).toBe(before);
      // Resume nach Edit liefert weiterhin den alten Snapshot.
      const recent = (await get('/api/sessions/recent')).body.active;
      expect(recent.resolved.exercises.find((e) => e.id === 'goblet').default_weight_kg).toBe(10);
      // Start nach dem Start nicht verschiebbar.
      const moved = await post(`/api/plan?revision_of=${res.body.plan_id}`, mutate(fixture(), 'start_date', '2027-01-04'));
      expect(moved.status).toBe(422);
    });

    it('Regression: gleicher day_key über Planwechsel — alte v1-Session wird nicht fortgesetzt', async () => {
      await post('/api/plan', v1Plan());
      const oldSession = await request(app).post('/api/sessions').set('Cookie', cookie).send({ day_key: 'kraft' });
      expect(oldSession.status).toBe(201);
      setNow('2026-12-20T11:00:00Z');
      await post('/api/plan', fixture());
      setNow('2026-12-28T08:00:00Z');
      const planId = (await get('/api/plan')).body.plan_id;
      const v2 = await start(planId, '2026-12-28', 'kraft');
      expect(v2.status).toBe(201);
      expect(v2.body.session_id).not.toBe(oldSession.body.session_id);
      // Alter Client ohne Termin bekommt den Termin dieser Woche statt der alten Session.
      const legacy = await request(app).post('/api/sessions').set('Cookie', cookie).send({ day_key: 'kraft' });
      expect(legacy.body.session_id).toBe(v2.body.session_id);
      expect((await get(`/api/sessions/${oldSession.body.session_id}/summary`)).status).toBe(200);
    });
  });
  describe('Messprotokoll, Begleitziele, Export', () => {
    it('Messung je lokalem Datum: 0 ≠ null, Teil-Update, leerer Tag verschwindet, nutzergetrennt', async () => {
      const put = (date, body) => request(app).put(`/api/measurements/${date}`).set('Cookie', cookie).send(body);
      expect((await put('2027-01-24', { pullups: 0, waist_cm: 88.5 })).body.measurement).toMatchObject({ pullups: 0, waist_cm: 88.5, pushups: null });
      expect((await put('2027-01-24', { steps: 9000 })).body.measurement).toMatchObject({ pullups: 0, steps: 9000 });
      expect((await put('2027-01-24', { recovery: 11 })).status).toBe(422);
      expect((await put('2027-01-24', { blutdruck: 120 })).status).toBe(422);
      const other = await login(app, 'partnerin@example.com', 'password2');
      expect((await request(app).get('/api/measurements').set('Cookie', other)).body.measurements).toEqual([]);
      await put('2027-01-24', { pullups: null, waist_cm: null, steps: null });
      expect((await get('/api/measurements')).body.measurements).toEqual([]);
    });

    it('Schritt-Begleitziele im Profil, ohne Trainingstermine', async () => {
      const goals = { steps: { weekly: [6500, 6500, 7000, 7000, 7500, 7500, 8000, 8000], after: [8000, 10000] } };
      const res = await request(app).put('/api/me/companion-goals').set('Cookie', cookie).send({ goals });
      expect(res.body.companion_goals).toEqual(goals);
      expect((await request(app).put('/api/me/companion-goals').set('Cookie', cookie).send({ goals: { steps: { weekly: [10] , after: null } } })).status).toBe(422);
    });

    it('Gesamtexport enthält v2-Plan ohne Laufzeitfelder', async () => {
      await importAndStart();
      const res = await get('/api/export');
      expect(res.body.plan).toEqual(JSON.parse(fixtureText));
      expect(res.body.measurements).toEqual([]);
    });
  });
});
