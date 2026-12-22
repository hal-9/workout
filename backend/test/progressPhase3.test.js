import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import request from 'supertest';
import { goalShare, rollingMean, weekMetric, weightTrend } from 'shared/trends';
import { setupTestApp } from './helpers.js';

const fixture = () => JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));
const day = (local_date, metrics, status = 'unknown') => ({
  local_date,
  metrics: Object.fromEntries(Object.entries(metrics).map(([k, value]) => [k, { value }])),
  nutrition: { status },
});

describe('Auswertungen (rein)', () => {
  it('Abnahme P3: 96, 95, 94 kg ergeben 95 bei n=3', () => {
    const days = [day('2027-01-04', { weight_kg: 96 }), day('2027-01-06', { weight_kg: 95 }), day('2027-01-08', { weight_kg: 94 })];
    expect(rollingMean(days, 'weight_kg', '2027-01-10')).toEqual({ mean: 95, n: 3 });
    expect(weightTrend(days, '2027-01-10')).toMatchObject({ mean: 95, n: 3, comparable: false, change: null });
  });

  it('Abnahme P3: zwei vollständige Proteintage und ein halber ergeben 125 g bei n=2', () => {
    const days = [
      day('2027-01-04', { protein_g: 100 }, 'complete'),
      day('2027-01-05', { protein_g: 150 }, 'complete'),
      day('2027-01-06', { protein_g: 20 }, 'partial'),
    ];
    expect(weekMetric(days, 'protein_g', '2027-01-04', '2027-01-10')).toMatchObject({ value: 125, n: 2, unit: 'g', comparable: false });
  });

  it('Vergleich erst ab drei Messtagen je Fenster; Lücken bleiben Lücken', () => {
    const week = (start, kg) => [0, 2, 4].map((i) => day(`2027-01-${String(start + i).padStart(2, '0')}`, { weight_kg: kg }));
    expect(weightTrend([...week(4, 96), ...week(11, 95)], '2027-01-17')).toMatchObject({ comparable: true, change: -1 });
    expect(weightTrend(week(4, 96), '2027-01-20')).toMatchObject({ mean: null, n: 0 });
  });

  it('Zielanteil: 0 Klimmzüge ist ein Startwert, keine Division durch null', () => {
    const goal = { direction: 'increase', target_min: 1, baseline_value: 0 };
    expect(goalShare(goal, 0)).toBe(0);
    expect(goalShare(goal, 1)).toBe(1);
    expect(goalShare({ ...goal, target_min: 5, baseline_value: 5 }, 4)).toBeNull();
    expect(goalShare({ direction: 'decrease', target_max: 90, baseline_value: 100 }, 95)).toBe(0.5);
  });
});

describe('Ziele, Checkpoints, Trends, Wochenbericht', () => {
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

  beforeEach(async () => {
    process.env.TEST_NOW = '2026-12-20T10:00:00Z';
    ({ app, db } = setupTestApp());
    cookie = await login('tuncay@example.com', 'password1');
    other = await login('fremde@example.com', 'password3');
    planId = (await as(cookie).post('/plan', fixture())).body.plan_id;
    db.prepare("UPDATE plans SET created_at = '2026-12-20 10:00:00'").run();
  });
  afterEach(() => delete process.env.TEST_NOW);

  // Einheit mit Sätzen, abgeschlossen am angegebenen Zeitpunkt.
  async function train(at, date, day_key, sets, { mode = 'normal' } = {}) {
    process.env.TEST_NOW = at;
    const { body } = await as(cookie).post('/sessions', { plan_id: planId, scheduled_date: date, day_key, mode });
    for (const s of sets) {
      const res = await as(cookie).post(`/sessions/${body.session_id}/sets`, { reps: null, weight_kg: null, duration_s: null, ...s });
      expect(res.status).toBe(200);
    }
    await as(cookie).post(`/sessions/${body.session_id}/finish`, {});
    db.prepare('UPDATE sessions SET finished_at = ? WHERE id = ?').run(at.replace('T', ' ').slice(0, 19), body.session_id);
    return body.session_id;
  }
  const bench = (reps, weight_kg = 15, extra = {}) => [1, 2].map((set_number) => ({ exercise_id: 'bank', set_number, reps, weight_kg, ...extra }));

  it('Wochenbericht: Planerfüllung, Modusmix, Ernährung nur vollständig, vorläufig bis Sonntag', async () => {
    await train('2026-12-28T18:00:00Z', '2026-12-28', 'kraft', bench(8));
    await train('2026-12-29T18:00:00Z', '2026-12-29', 'ausdauer', [], { mode: 'short' });
    await as(cookie).put('/goals', { metric: 'protein_g', direction: 'increase', target_min: 120, start_date: '2026-12-28' });
    const put = (date, protein_g, nutrition_status) => as(cookie).put(`/health/days/${date}`, { values: { protein_g }, nutrition_status });
    process.env.TEST_NOW = '2026-12-31T10:00:00Z';
    await put('2026-12-28', 100, 'complete');
    await put('2026-12-29', 150, 'complete');
    await put('2026-12-30', 20, 'partial');

    let report = (await as(cookie).get('/progress/weeks/2026-12-28')).body;
    expect(report).toMatchObject({ status: 'preliminary', plan: { planned: 4, done: 2, modes: { normal: 1, light: 0, short: 1 } }, training_days: 2 });
    expect(report.metrics.protein_g).toMatchObject({ value: 125, n: 2, possible: 4 });
    expect(report.metrics.protein_g.goal).toMatchObject({ hit: 1, recorded: 2, open: 2, text: '1 von 2 erfassten Tagen, 2 offen' });
    expect(report.metrics.steps).toMatchObject({ value: null, n: 0 });

    // Korrektur wirkt sofort, Woche wird am Montag endgültig.
    await put('2026-12-28', 130, 'complete');
    process.env.TEST_NOW = '2027-01-03T22:59:00Z';
    expect((await as(cookie).get('/progress/weeks/2026-12-28')).body.status).toBe('preliminary');
    process.env.TEST_NOW = '2027-01-03T23:00:00Z';
    report = (await as(cookie).get('/progress/weeks/2026-12-28')).body;
    expect(report).toMatchObject({ status: 'final', plan: { missed: 2 } });
    expect(report.metrics.protein_g).toMatchObject({ value: 140, possible: 7 });

    expect((await as(cookie).get('/progress/weeks/2026-12-29')).status).toBe(422);
    const foreign = (await as(other).get('/progress/weeks/2026-12-28')).body;
    expect(foreign).toMatchObject({ plan: null, workouts: 0 });
    expect(foreign.metrics.protein_g.value).toBeNull();
  });

  it('Trends: nur Vergleichbares — kein Warm-up, kein Light, keine andere Satzzahl', async () => {
    await train('2026-12-28T18:00:00Z', '2026-12-28', 'kraft', bench(8));
    await train('2027-01-04T18:00:00Z', '2027-01-04', 'kraft', [...bench(5, 15), { exercise_id: 'bank', set_number: 3, reps: 5, weight_kg: 5, set_type: 'warmup' }], { mode: 'light' });
    await train('2027-01-11T18:00:00Z', '2027-01-11', 'kraft', [...bench(10), { exercise_id: 'bank', set_number: 3, reps: 12, weight_kg: 5, set_type: 'warmup' }]);
    const { strength } = (await as(cookie).get('/progress/trends?range=30d')).body;
    expect(strength).toHaveLength(1);
    expect(strength[0]).toMatchObject({ exercise_id: 'bank', kind: 'more_reps', load_unit: 'per_hand', dates: ['2026-12-28', '2027-01-11'] });
    expect((await as(cookie).get('/progress/trends?range=7d')).status).toBe(422);
    expect((await as(other).get('/progress/trends?range=plan')).status).toBe(404);
    expect((await as(cookie).get('/progress/trends?range=plan')).body.from).toBe('2026-12-28');
  });

  it('Laufen: Zeit am Stück getrennt von der Gesamtdauer mit Gehpausen', async () => {
    process.env.TEST_NOW = '2026-12-29T18:00:00Z';
    const { body } = await as(cookie).post('/sessions', { plan_id: planId, scheduled_date: '2026-12-29', day_key: 'ausdauer' });
    await as(cookie).post(`/sessions/${body.session_id}/interval`, {
      exercise_id: 'laufen', event_id: 'iv-event-1', seq: 1, status: 'done', segment: 'done', round: 5, remaining_s: 0, ends_at: null, elapsed_s: 1800,
    });
    await as(cookie).post(`/sessions/${body.session_id}/finish`, {});
    db.prepare("UPDATE sessions SET finished_at = '2026-12-29 18:30:00'").run();
    const { endurance } = (await as(cookie).get('/progress/trends')).body;
    expect(endurance.runs).toEqual([{ date: '2026-12-29', continuous_min: 4, total_min: 30, complete: true }]);
    expect(endurance.longest).toMatchObject({ continuous_min: 4 });
  });

  it('Ziele: versioniert, archivierbar, auch ohne v2-Plan, nur eigene', async () => {
    process.env.TEST_NOW = '2027-01-10T10:00:00Z';
    const goal = { metric: 'weight_kg', direction: 'decrease', target_max: 90, baseline_value: 96, baseline_date: '2027-01-01', start_date: '2027-01-01' };
    await as(cookie).put('/goals', goal);
    const { goals } = (await as(cookie).put('/goals', { ...goal, target_max: 92, start_date: '2027-01-10' })).body;
    expect(goals.map((g) => [g.target_max, g.start_date, g.end_date])).toEqual([[90, '2027-01-01', '2027-01-09'], [92, '2027-01-10', null]]);
    expect((await as(other).del(`/goals/${goals[1].id}`)).status).toBe(404);
    expect((await as(other).get('/goals')).body.goals).toEqual([]);
    expect((await as(cookie).del(`/goals/${goals[1].id}`)).status).toBe(200);
    expect((await as(cookie).get('/progress/trends')).body.goals).toEqual([]);
    expect((await as(cookie).get('/goals')).body.goals).toHaveLength(2);
    expect((await as(other).put('/goals', { metric: 'pullups', direction: 'increase', target_min: 1, baseline_value: 0, baseline_date: '2027-01-01', start_date: '2027-01-01' })).status).toBe(200);
    expect((await as(cookie).put('/goals', { metric: 'protein_g', direction: 'range', target_min: 150, target_max: 120, start_date: '2027-01-01' })).status).toBe(422);
  });

  it('Checkpoint: Entwurf, fortsetzen, korrigieren — ein Messwert, keine Duplikate, 0 zählt', async () => {
    expect((await as(cookie).put('/plan/checkpoints/4', { status: 'draft' })).status).toBe(404); // Plan läuft noch nicht
    process.env.TEST_NOW = '2027-01-05T10:00:00Z';
    await as(cookie).put('/measurements/2027-01-05', { pullups: 0, pushups: 5 });
    expect((await as(cookie).put('/plan/checkpoints/4', { status: 'draft' })).status).toBe(409);
    process.env.TEST_NOW = '2027-01-22T10:00:00Z';
    await as(cookie).put('/plan/checkpoints/4', { status: 'draft', measurements: { pullups: 0 } });
    await as(cookie).put('/plan/checkpoints/4', { status: 'draft', measurements: { pushups: 8 }, answers: { wellbeing: 4 } });
    const done = (await as(cookie).put('/plan/checkpoints/4', { status: 'done', skipped: ['hang_s'], answers: { time: 'knapp' } })).body;
    const four = done.checkpoints[0];
    expect(done.checkpoints.map((c) => c.date)).toEqual(['2027-01-24', '2027-02-21', '2027-03-21']);
    expect(four).toMatchObject({ status: 'done', measured_on: '2027-01-22', answers: { wellbeing: 4, time: 'knapp' } });
    const test = (metric) => four.tests.find((t) => t.metric === metric);
    expect(test('pullups')).toMatchObject({ value: 0, compare: { value: 0, date: '2027-01-05', change: 0 } });
    expect(test('pushups')).toMatchObject({ value: 8, compare: { value: 5, change: 3 } });
    expect(test('hang_s')).toMatchObject({ value: null, skipped: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM plan_checkpoints').get().n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM measurements').get().n).toBe(2);

    // Datum korrigieren: Werte ziehen um.
    await as(cookie).put('/plan/checkpoints/4', { status: 'done', measured_on: '2027-01-21' });
    expect(db.prepare("SELECT local_date FROM measurements WHERE pushups = 8").all()).toEqual([{ local_date: '2027-01-21' }]);

    // Revision ohne Woche-4-Checkpoint: bleibt sichtbar und wird im nächsten verglichen.
    const edited = fixture();
    edited.checkpoints = [8, 12];
    await as(cookie).post(`/plan?revision_of=${planId}`, edited);
    process.env.TEST_NOW = '2027-02-20T10:00:00Z';
    const next = (await as(cookie).put('/plan/checkpoints/8', { status: 'done', measurements: { pushups: 10 } })).body;
    expect(next.checkpoints.map((c) => [c.week, c.planned])).toEqual([[4, false], [8, true], [12, true]]);
    expect(next.checkpoints[1].tests.find((t) => t.metric === 'pushups').compare).toMatchObject({ value: 8, date: '2027-01-21', change: 2 });
    expect((await as(other).get('/plan/checkpoints')).status).toBe(404);
  });
});
