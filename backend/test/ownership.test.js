import fs from 'node:fs';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setupTestApp } from './helpers.js';

const plan = JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));

// Ein Konto legt überall Daten an, ein fremdes versucht jede Route mit fremder Id.
describe('Eigentum über alle Wege mit Id', () => {
  let app;
  let db;
  let owner;
  let stranger;
  const agent = async (email, password) => {
    const a = request.agent(app);
    await a.post('/api/login').send({ email, password }).expect(200);
    return a;
  };
  const ok = async (req) => {
    const res = await req.set('X-Plan-Schema', '2');
    expect(res.status, `${res.req.method} ${res.req.path}: ${res.text.slice(0, 200)}`).toBeLessThan(300);
    return res.body;
  };

  beforeEach(async () => {
    ({ app, db } = setupTestApp());
    process.env.TEST_NOW = '2026-12-20T10:00:00Z';
    owner = await agent('tuncay@example.com', 'password1');
    stranger = await agent('fremde@example.com', 'password3');
    const { plan_id } = await ok(owner.post('/api/plan').send(plan));
    process.env.TEST_NOW = '2026-12-28T10:00:00Z';
    await ok(owner.post('/api/sessions').send({ plan_id, scheduled_date: '2026-12-28', day_key: 'kraft', mode: 'normal' }));
    await ok(owner.post('/api/sessions/1/sets').send({ exercise_id: 'liegestuetz-a', set_number: 1, reps: 8, weight_kg: null, duration_s: null }));
    await ok(owner.post('/api/plan/pauses').send({ from_date: '2027-02-01', to_date: '2027-02-07', reason: 'privat' }));
    await ok(owner.put('/api/exercise-notes/goblet').send({ note: 'privat' }));
    await ok(owner.post('/api/meal-favorites').send({ name: 'privat' }));
    await ok(owner.put('/api/meal-preferences').send({ diet: 'vegan', excluded: ['privat'] }));
    await ok(owner.put('/api/goals').send({ metric: 'protein_g', direction: 'increase', target_min: 150, start_date: '2026-12-28' }));
    await ok(owner.post('/api/challenges').send({ title: 'privat', from_date: '2026-12-28', to_date: '2027-02-28' }));
    await ok(owner.put('/api/locations/hotel').send({ equipment: [] }));
    await ok(owner.post('/api/plan/travel').send({ location: 'hotel', from_date: '2026-12-31', to_date: '2026-12-31', slots: [{ date: '2026-12-31', day_key: 'ruecken' }] }));
    await ok(owner.post('/api/health/connections').send({ metrics: ['protein_g'] }));
    await ok(owner.put('/api/health/days/2026-12-28').send({ values: { protein_g: 158 } }));
    await ok(owner.put('/api/health/settings').send({ disabled_sources: [] }));
    await ok(owner.put('/api/measurements/2026-12-28').send({ weight_kg: 96 }));
  });
  afterEach(() => delete process.env.TEST_NOW);

  const dump = () =>
    JSON.stringify(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'auth_sessions'").all()
        .map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()])
    );

  it('fremde Schreib- und Löschversuche: 404 und keine Zeile geändert', async () => {
    const before = dump();
    const set = { exercise_id: 'liegestuetz-a', set_number: 1 };
    const attempts = [
      ['get', '/sessions/1/summary'],
      ['get', '/sessions/1/evaluation'],
      ['post', '/sessions/1/sets', { ...set, reps: 99, weight_kg: null, duration_s: null }],
      ['delete', '/sessions/1/sets', set],
      ['post', '/sessions/1/finish', {}],
      ['post', '/sessions/1/discard', {}],
      ['post', '/sessions/1/note', { note: 'x' }],
      ['post', '/sessions/1/readiness', { sleep: 3 }],
      ['post', '/sessions/1/adaptations', { light: true }],
      ['post', '/sessions/1/budget', { budget: 30, version: 'x' }],
      ['post', '/sessions/1/resolve', { mode: 'light' }],
      ['post', '/sessions/1/rpe', { exercise_id: 'liegestuetz-a', rir: 2 }],
      ['post', '/sessions/1/interval', {}],
      ['delete', '/plan/pauses/1'],
      ['delete', '/plan/travel/1'],
      ['put', '/meal-favorites/1', { name: 'x' }],
      ['delete', '/meal-favorites/1'],
      ['delete', '/goals/1'],
      ['post', '/challenges/1/accept', {}],
      ['post', '/challenges/1/leave', {}],
      ['post', '/challenges/1/end', {}],
      ['post', '/challenges/1/invite', { user_id: 2 }],
      ['delete', '/health/connections/1'],
    ];
    for (const [method, url, body] of attempts) {
      const res = await stranger[method](`/api${url}`).set('X-Plan-Schema', '2').send(body);
      expect.soft(res.status, `${method} ${url}`).toBe(404);
      const anonymous = await request(app)[method](`/api${url}`).send(body);
      expect.soft(anonymous.status, `anonym ${method} ${url}`).toBe(401);
    }
    expect(dump()).toBe(before);
  });

  it('Export: eigene Daten vollständig, fremder Export enthält nichts davon', async () => {
    const mine = await ok(owner.get('/api/export'));
    const text = JSON.stringify(mine);
    expect(text).not.toMatch(/token|digest/);
    expect(JSON.stringify(await ok(stranger.get('/api/export')))).not.toContain('privat');

    // Jede Tabelle mit user_id ist im Export oder hier begründet ausgenommen.
    const left = [
      'auth_sessions', 'push_subscriptions', // Zugänge
      'health_connections', // Zugang; nur Name und Rechte wären harmlos, stehen in der App
      'coach_texts', // aus den Daten abgeleitet
      'challenge_members', 'challenge_contributions', // abgeleitet, betrifft andere Konten
      // Bestand vor der Roadmap: aktiver Plan steckt als `plan` im Export, der Rest ist Bedienzustand
      'plans', 'plan_schedules', 'interval_stages', 'wrapped_seen', 'progression_snoozes', 'coach_hints', 'unavailable_weights',
    ];
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name)
      .filter((t) => db.pragma(`table_info(${t})`).some((c) => c.name === 'user_id'));
    const source = fs.readFileSync(new URL('../src/routes/export.js', import.meta.url), 'utf8') + fs.readFileSync(new URL('../src/health.js', import.meta.url), 'utf8');
    expect(tables.filter((t) => !left.includes(t) && !source.includes(t))).toEqual([]);
  });
});
