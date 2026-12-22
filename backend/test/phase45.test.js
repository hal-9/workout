import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import request from 'supertest';
import { parsePlan } from 'shared';
import { mealSuitability, suggestMeals } from 'shared/meals';
import { evaluateMilestones, isFreeVariant } from 'shared/milestones';
import { recoveryOffer, sleepContext } from 'shared/recovery';
import { setupTestApp } from './helpers.js';

const { generateContentMock } = vi.hoisted(() => ({ generateContentMock: vi.fn() }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({ models: { generateContent: generateContentMock } })),
}));

const fixture = () => JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));

describe('Regeln (rein)', () => {
  it('Erholung: Energie ≤ 2 oder Muskelkater ≥ 4 bieten die leichte Version an, sonst nichts', () => {
    expect(recoveryOffer({ energy: 2, soreness: 1 })).toMatchObject({ light: true, reasons: ['Energie 2 von 5'] });
    expect(recoveryOffer({ soreness: 4 }).light).toBe(true);
    expect(recoveryOffer({ energy: 3, soreness: 3 }).light).toBe(false);
    expect(recoveryOffer({}).light).toBe(false);
    const nights = (n) => Array.from({ length: n }, (_, i) => ({ local_date: `2027-01-${String(i + 1).padStart(2, '0')}`, metrics: { sleep_min: { value: 420 } } }));
    expect(sleepContext(nights(14), '2027-01-14')).toBeNull();
    expect(sleepContext(nights(15), '2027-01-15')).toEqual({ last_min: 420, usual_min: 420, n: 14 });
  });

  it('Mahlzeiten: vegetarisch mit Ei und Milch, ohne Koriander und Zitronengras', () => {
    const prefs = { diet: 'vegetarian', excluded: ['Koriander', 'Zitronengras'] };
    const meal = (id, over) => ({ id, name: `M${id}`, kcal: 500, protein_g: 30, prep_minutes: 10, diet: 'vegetarian', contains: ['Ei', 'Milch'], free_from: [], ...over });
    expect(mealSuitability(meal(1), prefs)).toBe('ok');
    expect(mealSuitability(meal(1, { diet: 'fish' }), prefs)).toBe('excluded');
    expect(mealSuitability(meal(1, { contains: ['frischer Koriander'] }), prefs)).toBe('excluded');
    expect(mealSuitability(meal(1, { contains: null }), prefs)).toBe('unknown');
    expect(mealSuitability(meal(1, { contains: null, free_from: ['koriander', 'zitronengras'] }), prefs)).toBe('ok');
    expect(mealSuitability(meal(1, { diet: null }), prefs)).toBe('unknown');

    const meals = [meal(1, { protein_g: 10 }), meal(2, { protein_g: 45, kcal: 900 }), meal(3, { protein_g: 40 }), meal(4, { protein_g: 35, prep_minutes: 45 }), meal(5, { diet: 'meat', protein_g: 60 }), meal(6, { protein_g: 50, contains: null })];
    const ranked = suggestMeals(meals, prefs, { protein_left: 40, energy_left: 700, max_minutes: 30, fresh: true });
    expect(ranked.suggestions.map((s) => s.meal.id)).toEqual([3, 1, 6]);
    expect(ranked.suggestions[0].reasons[0]).toContain('40 g Protein');
    expect(suggestMeals(meals, prefs, {}).mode).toBe('favorites');
  });

  it('Meilensteine: frei, erhöht und unterstützt streng getrennt', () => {
    const bw = (name, extra = {}) => ({ type: 'bw', name, ...extra });
    expect(isFreeVariant('ten_pushups', bw('Liegestütze'))).toBe(true);
    expect(isFreeVariant('ten_pushups', bw('Erhöhte Liegestütze'))).toBe(false);
    expect(isFreeVariant('ten_pushups', bw('Knie-Liegestütze'))).toBe(false);
    expect(isFreeVariant('first_pullup', bw('Klimmzug mit Band', { band_assisted: true }))).toBe(false);
    expect(isFreeVariant('first_pullup', bw('Klimmzug', { band_assisted: true }))).toBe(false);
    expect(isFreeVariant('first_pullup', bw('Klimmzug'))).toBe(true);

    const empty = { sessions: [], weeks: [], sets: [], measurements: [], runs: [], pauses: [], blocks: [] };
    expect(evaluateMilestones(empty)).toEqual([]);
    const week = (monday, met, paused = false) => ({ monday, met, paused });
    const rules = (over) => evaluateMilestones({ ...empty, ...over }).map((m) => m.rule);
    const four = [week('2027-01-04', true), week('2027-01-11', true), week('2027-01-18', false, true), week('2027-01-25', true), week('2027-02-01', true)];
    expect(rules({ weeks: four })).toEqual(['four_weeks']);
    expect(rules({ weeks: four.slice(0, 4) })).toEqual([]);
    expect(rules({ measurements: [{ date: '2027-01-01', pullups: 0, pushups: 9 }] })).toEqual([]);
    expect(rules({ measurements: [{ date: '2027-01-01', pullups: 1, pushups: 10 }] })).toEqual(['ten_pushups', 'first_pullup']);
    expect(rules({ runs: [{ date: '2027-01-01', continuous_min: 29.9 }] })).toEqual([]);
  });
});

describe('Coach, Folgeblock, Motivation über die API', () => {
  let app;
  let db;
  let cookie;
  let friend;
  let stranger;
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
    friend = await login('partnerin@example.com', 'password2');
    stranger = await login('fremde@example.com', 'password3');
    planId = (await as(cookie).post('/plan', fixture())).body.plan_id;
    db.prepare("UPDATE plans SET created_at = '2026-12-20 10:00:00'").run();
    generateContentMock.mockReset();
  });
  afterEach(() => {
    for (const key of ['TEST_NOW', 'GEMINI_API_KEY', 'FEATURE_COACHING', 'FEATURE_CHALLENGES']) delete process.env[key];
  });

  async function train(date, day_key, { mode = 'normal', budget, sets = [], user = cookie, plan = planId, pain } = {}) {
    process.env.TEST_NOW = `${date}T17:00:00Z`;
    const res = await as(user).post('/sessions', { plan_id: plan, scheduled_date: date, day_key, mode, ...(budget && { budget }) });
    expect(res.status).toBe(201);
    for (const s of sets) await as(user).post(`/sessions/${res.body.session_id}/sets`, { reps: null, weight_kg: null, duration_s: null, ...s });
    if (pain) await as(user).post(`/sessions/${res.body.session_id}/readiness`, { pain: true });
    await as(user).post(`/sessions/${res.body.session_id}/finish`, {});
    db.prepare('UPDATE sessions SET finished_at = ? WHERE id = ?').run(`${date} 18:00:00`, res.body.session_id);
    return res.body.session_id;
  }
  const MONDAYS = ['2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18'];

  describe('Coach', () => {
    it('gekürzte Montage: mit Zeitgrund Vorschlag, ohne Grund Rückfrage, Antwort zählt', async () => {
      for (const [i, date] of MONDAYS.entries()) await train(date, 'kraft', i === 0 ? {} : { mode: 'short' });
      const facts = async () => (await as(cookie).get('/coach/weeks/2027-01-18')).body.facts;
      const ask = (await facts()).find((f) => f.rule_id === 'weekday_ask');
      expect(ask).toMatchObject({ n: 4, values: { shortened: 3, of: 4 }, action: { id: 'answer_reason' } });
      expect(ask.text).toContain('3 der letzten 4 Montage');
      await as(cookie).post('/coach/decisions', { fact_id: ask.id, decision: 'answered', answer: 'zeit' });
      expect((await facts()).map((f) => f.rule_id)).toContain('weekday_time');
      await as(cookie).post('/coach/decisions', { fact_id: ask.id, decision: 'dismissed' });
      expect((await facts()).some((f) => f.rule_id.startsWith('weekday'))).toBe(false);
    });

    it('Zeitbudget ist dokumentierter Grund; drei Termine oder Pausen reichen nicht', async () => {
      for (const date of MONDAYS.slice(0, 3)) await train(date, 'kraft', { budget: 45 });
      const facts = async (monday) => (await as(cookie).get(`/coach/weeks/${monday}`)).body.facts.map((f) => f.rule_id);
      expect(await facts('2027-01-11')).not.toContain('weekday_time');
      await train(MONDAYS[3], 'kraft', { budget: 45 });
      expect(await facts('2027-01-18')).toContain('weekday_time');
    });

    it('ohne Einwilligung kein Modellaufruf; mit Einwilligung nur erlaubte Felder und geprüfter Text', async () => {
      process.env.GEMINI_API_KEY = 'test';
      await train('2026-12-28', 'kraft', { sets: [{ exercise_id: 'bank', set_number: 1, reps: 8, weight_kg: 15 }] });
      generateContentMock.mockReset();
      const url = '/coach/weeks/2026-12-28';
      expect((await as(cookie).post(`${url}/text`)).body.source).toBe('rules');
      expect(generateContentMock).not.toHaveBeenCalled();

      await as(cookie).put('/coach/consents', { weekly_ai: true });
      const reply = (body) => generateContentMock.mockResolvedValueOnce({ text: JSON.stringify(body) });
      reply({ intro: 'Du hast 5 kg geschafft', order: ['f1'] }); // Zahl im Text
      expect((await as(cookie).post(`${url}/text`)).body.source).toBe('rules');
      reply({ intro: 'Guter Anfang', order: ['f99'] }); // erfundene Referenz
      expect((await as(cookie).post(`${url}/text`)).body.source).toBe('rules');
      generateContentMock.mockRejectedValueOnce(new Error('timeout'));
      expect((await as(cookie).post(`${url}/text`)).body.source).toBe('rules');
      reply({ intro: 'Ein ruhiger Start in den Plan', order: ['f1'] });
      const ok = (await as(cookie).post(`${url}/text`)).body;
      expect(ok).toMatchObject({ source: 'ai', intro: 'Ein ruhiger Start in den Plan' });
      expect(ok.facts[0].text).toBe('1 von 4 Terminen geschafft.');

      const sent = JSON.parse(generateContentMock.mock.calls[0][0].contents);
      expect(Object.keys(sent)).toEqual(['facts']);
      for (const f of sent.facts) expect(Object.keys(f).sort()).toEqual(['category', 'id', 'n', 'rule']);

      await as(cookie).put('/coach/consents', { weekly_ai: false });
      expect((await as(cookie).get(url)).body.source).toBe('rules');
      expect(db.prepare('SELECT COUNT(*) AS n FROM coach_texts').get().n).toBe(0);
    });

    it('Gesundheitsfakten gehen nur mit eigener Einwilligung an das Modell', async () => {
      process.env.GEMINI_API_KEY = 'test';
      await as(cookie).put('/goals', { metric: 'protein_g', direction: 'increase', target_min: 100, start_date: '2026-12-01' });
      process.env.TEST_NOW = '2027-01-02T10:00:00Z';
      for (const d of ['2026-12-28', '2026-12-29', '2026-12-30']) await as(cookie).put(`/health/days/${d}`, { values: { protein_g: 120 }, nutrition_status: 'complete' });
      await as(cookie).put('/coach/consents', { weekly_ai: true });
      generateContentMock.mockResolvedValue({ text: '{}' });
      const view = (await as(cookie).post('/coach/weeks/2026-12-28/text')).body;
      expect(view.facts.map((f) => f.rule_id)).toContain('protein_goal');
      expect(generateContentMock.mock.calls[0][0].contents).not.toContain('health');
      await as(cookie).put('/coach/consents', { health_context: true });
      await as(cookie).post('/coach/weeks/2026-12-28/text');
      expect(generateContentMock.mock.calls[1][0].contents).toContain('protein_goal');
    });

    it('Schalter aus: keine Vorschläge, Widerruf geht trotzdem', async () => {
      process.env.FEATURE_COACHING = 'off';
      expect((await as(cookie).get('/coach/weeks/2026-12-28')).status).toBe(503);
      expect((await as(cookie).put('/coach/consents', { session_ai: false })).body.session_ai).toBe(false);
    });
  });

  it('Mahlzeiten: CRUD nur für eigene, Vorschläge schreiben nichts', async () => {
    const meal = { name: 'Rührei', portion: '3 Eier', kcal: 320, protein_g: 24, prep_minutes: 10, diet: 'vegetarian', contains: ['Ei', 'Milch'] };
    const { id } = (await as(cookie).post('/meal-favorites', meal)).body.meal;
    expect((await as(friend).put(`/meal-favorites/${id}`, meal)).status).toBe(404);
    expect((await as(friend).del(`/meal-favorites/${id}`)).status).toBe(404);
    expect((await as(friend).get('/meal-favorites')).body.meals).toEqual([]);
    process.env.TEST_NOW = '2027-01-05T10:00:00Z';
    expect((await as(cookie).get('/meal-suggestions')).body.mode).toBe('favorites');
    await as(cookie).put('/goals', { metric: 'protein_g', direction: 'increase', target_min: 120, start_date: '2027-01-01' });
    await as(cookie).put('/health/days/2027-01-05', { values: { protein_g: 100 } });
    const res = (await as(cookie).get('/meal-suggestions?minutes=15')).body;
    expect(res).toMatchObject({ mode: 'ranked', context: { protein_left: 20 } });
    expect(res.suggestions).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM health_daily_values').get().n).toBe(1);
    expect((await as(cookie).del(`/meal-favorites/${id}`)).status).toBe(200);
  });

  it('Folgeblock: gültiger Entwurf mit Begründungen, schreibt nichts, Übernahme über POST /plan', async () => {
    expect((await as(cookie).post('/plan/next-block', {})).status).toBe(409);
    await train('2027-03-08', 'kraft', { sets: [1, 2, 3].map((set_number) => ({ exercise_id: 'heben', set_number, reps: 15, weight_kg: 10 })) });
    db.prepare('INSERT INTO exercise_rpe (session_id, exercise_id, rir) SELECT id, ?, 3 FROM sessions').run('heben');
    db.prepare('INSERT INTO interval_stages (user_id, revision_group, interval_key, stage) VALUES (1, ?, ?, 2)').run(planId, 'lauf');
    process.env.TEST_NOW = '2027-03-19T10:00:00Z';
    await as(cookie).put('/plan/checkpoints/12', { status: 'done', measurements: { pushups: 9 }, answers: { time: 'knapp', preferences: 'mehr Rudern' } });
    const before = db.prepare('SELECT COUNT(*) AS n FROM plans').get().n;

    const options = { days: { athletik: null, ruecken: 'fri' }, equipment: ['kurzhantel', 'band', 'cardio'] };
    const { body } = await as(cookie).post('/plan/next-block', options);
    expect((await as(cookie).post('/plan/next-block', options)).body).toEqual(body);
    expect(body.issues).toEqual([]);
    expect(body).toMatchObject({ valid: true, preferences: 'mehr Rudern', draft: { start_date: '2027-03-22' } });
    expect(parsePlan(body.draft).success).toBe(true);
    expect(body.changes.map((c) => c.kind)).toEqual(expect.arrayContaining(['load', 'time', 'run', 'days']));
    expect(body.changes.find((c) => c.kind === 'load')).toMatchObject({ reason: expect.stringContaining('RIR 3') });
    expect(body.draft.days.map((d) => [d.key, d.weekday])).toEqual([['kraft', 'mon'], ['ausdauer', 'tue'], ['ruecken', 'fri']]);
    expect(body.open.some((t) => t.includes('Alternative'))).toBe(true);
    expect(body.open.some((t) => t.includes('Kontrolliertes Hängen'))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM plans').get().n).toBe(before);

    const applied = await as(cookie).post('/plan', body.draft);
    expect(applied.body).toMatchObject({ state: 'pending', start_date: '2027-03-22' });
  });

  it('Meilensteine: Rückkehr nach Pause, Neuberechnung nach Verwerfen, keine Doppelten', async () => {
    process.env.TEST_NOW = '2027-01-04T08:00:00Z';
    await as(cookie).post('/plan/pauses', { from_date: '2027-01-04', to_date: '2027-01-10' });
    const id = await train('2027-01-11', 'kraft');
    const list = async () => (await as(cookie).get('/milestones')).body;
    expect((await list()).achieved.map((m) => m.rule).sort()).toEqual(['first_workout', 'return_after_pause']);
    expect((await list()).achieved).toHaveLength(2);
    expect((await list()).achieved[0].is_new).toBe(true);
    await as(cookie).post('/milestones/seen');
    expect((await list()).achieved.every((m) => !m.is_new)).toBe(true);
    await as(cookie).post(`/sessions/${id}/discard`);
    expect((await list()).achieved).toEqual([]);
    expect((await as(friend).get('/milestones')).body.achieved).toEqual([]);
  });

  describe('Challenges', () => {
    const v1 = { schema_version: 1, name: 'P', days: [{ key: 'a', name: 'A', focus: '', exercises: [{ id: 'pu', name: 'Liegestütze', muscle: 'Brust', type: 'bw', sets: 1, target_reps: '8', target_seconds: null, default_weight_kg: null, cue: '', video_query: '' }] }] };
    async function workout(user, at) {
      const { body } = await as(user).post('/sessions', { day_key: 'a' });
      await as(user).post(`/sessions/${body.session_id}/finish`, {});
      db.prepare('UPDATE sessions SET finished_at = ? WHERE id = ?').run(at, body.session_id);
      return body.session_id;
    }
    const partnerId = () => db.prepare("SELECT id FROM users WHERE name = 'partnerin'").get().id;
    const strangerId = () => db.prepare("SELECT id FROM users WHERE name = 'fremde'").get().id;
    let id;
    beforeEach(async () => {
      await as(cookie).del('/plan/pending');
      process.env.TEST_NOW = '2027-01-02T08:00:00Z';
      await as(cookie).post('/plan', v1);
      await as(friend).post('/plan', v1);
      const res = await as(cookie).post('/challenges', { title: 'Januar', target: 40, from_date: '2027-01-01', to_date: '2027-01-31', invite: [partnerId()] });
      expect(res.status).toBe(201);
      id = res.body.id;
    });
    const get = async (user) => (await as(user).get(`/challenges/${id}`)).body;

    it('Abnahme P5: zwei Konten gemeinsam, Wiederholung ohne Effekt, Drittes sieht nichts', async () => {
      await workout(friend, '2027-01-02 09:00:00'); // vor dem Beitritt
      expect(await get(friend)).toMatchObject({ membership: 'invited' });
      expect((await get(friend)).members).toBeUndefined();
      process.env.TEST_NOW = '2027-01-03T08:00:00Z';
      await as(friend).post(`/challenges/${id}/accept`);
      await as(friend).post(`/challenges/${id}/accept`);

      const s1 = await workout(cookie, '2027-01-03 18:00:00');
      const s2 = await workout(friend, '2027-01-31 22:30:00'); // 23:30 in Berlin
      await workout(friend, '2027-01-31 23:30:00'); // schon Februar
      await as(cookie).post(`/sessions/${s1}/finish`, {}); // Replay
      expect(await get(cookie)).toMatchObject({ progress: 2, own: 1, members: ['tuncay', 'partnerin'] });
      expect(await get(friend)).toMatchObject({ progress: 2, own: 1 });
      expect(JSON.stringify(await get(friend))).not.toMatch(/day_key|weight|kcal|session/);

      expect((await as(stranger).get(`/challenges/${id}`)).status).toBe(404);
      expect((await as(stranger).get('/challenges')).body.challenges).toEqual([]);
      expect((await as(stranger).post(`/challenges/${id}/accept`)).status).toBe(404);

      await as(friend).post(`/sessions/${s2}/discard`);
      expect((await get(cookie)).progress).toBe(1);
      expect(db.prepare('SELECT COUNT(*) AS n FROM challenge_contributions').get().n).toBe(1);
    });

    it('Verlassen und Entfreunden entfernen Zugriff und Beiträge', async () => {
      await as(friend).post(`/challenges/${id}/accept`);
      await workout(friend, '2027-01-05 18:00:00');
      expect((await get(cookie)).progress).toBe(1);
      await as(cookie).del(`/friends/${partnerId()}`);
      expect((await as(friend).get(`/challenges/${id}`)).status).toBe(404);
      expect(await get(cookie)).toMatchObject({ progress: 0, members: ['tuncay'] });
      expect(db.prepare('SELECT COUNT(*) AS n FROM challenge_contributions').get().n).toBe(0);
    });

    it('nur Freunde einladen, nur der Ersteller beendet, Schalter sperrt Neues', async () => {
      expect((await as(cookie).post(`/challenges/${id}/invite`, { user_id: strangerId() })).status).toBe(403);
      expect((await as(friend).post(`/challenges/${id}/end`)).status).toBe(404);
      expect((await as(cookie).post(`/challenges/${id}/leave`)).status).toBe(409);
      expect((await as(cookie).post(`/challenges/${id}/end`)).body.status).toBe('ended');
      expect((await as(friend).post(`/challenges/${id}/accept`)).status).toBe(409);
      expect((await as(friend).post(`/challenges/${id}/leave`)).status).toBe(200);
      process.env.FEATURE_CHALLENGES = 'off';
      expect((await as(cookie).post('/challenges', { title: 'x', from_date: '2027-01-01', to_date: '2027-01-02' })).status).toBe(503);
      expect((await as(cookie).get('/challenges')).body.challenges).toHaveLength(1);
    });

    it('gemeinsame Trainingstage und Wochenkonstanz brauchen alle', async () => {
      await as(friend).post(`/challenges/${id}/accept`);
      for (const kind of ['shared_days', 'weeks']) {
        db.prepare('UPDATE challenges SET kind = ? WHERE id = ?').run(kind, id);
        expect((await get(cookie)).progress).toBe(0);
      }
      for (const day of ['04', '06']) for (const user of [cookie, friend]) await workout(user, `2027-01-${day} 18:00:00`);
      await workout(cookie, '2027-01-12 18:00:00');
      expect((await get(cookie)).progress).toBe(1); // eine Woche
      db.prepare("UPDATE challenges SET kind = 'shared_days' WHERE id = ?").run(id);
      expect((await get(cookie)).progress).toBe(2);
    });
  });

  it('Reise: Alternative bevorzugt, Lücken benannt, Pause hat Vorrang, danach wieder Originalplan', async () => {
    process.env.TEST_NOW = '2026-12-29T08:00:00Z';
    await as(cookie).put('/locations/hotel', { equipment: ['band'] });
    const slots = [{ date: '2026-12-31', day_key: 'ruecken' }];
    const trip = { from_date: '2026-12-30', to_date: '2027-01-03', location: 'hotel', budget: 45, slots };
    expect((await as(cookie).post('/plan/travel', { ...trip, slots: [{ date: '2026-12-28', day_key: 'kraft' }] })).status).toBe(422);
    const { id } = (await as(cookie).post('/plan/travel', trip)).body;
    const slot = async (key) => (await as(cookie).get('/plan/schedule')).body.active.week_slots.find((s) => s.day_key === key);
    const travel = (await slot('ruecken')).travel;
    expect(travel).toMatchObject({ location: 'hotel', budget: 45, alternatives: ['klimmzug-b'] });
    expect(travel.missing.map((m) => m.id)).toContain('druecken');
    expect((await slot('athletik')).travel).toBeUndefined();
    expect((await as(cookie).post('/plan/travel', trip)).status).toBe(409);
    expect((await as(cookie).get('/plan')).body.days[2].exercises.map((e) => e.id)).toContain('klimmzug-b');

    await as(cookie).post('/plan/pauses', { from_date: '2026-12-31', to_date: '2026-12-31' });
    expect(await slot('ruecken')).toMatchObject({ status: 'paused' });
    expect((await slot('ruecken')).travel).toBeUndefined();
    expect((await as(friend).del(`/plan/travel/${id}`)).status).toBe(404);
    expect((await as(cookie).del(`/plan/travel/${id}`)).status).toBe(200);
    expect((await as(friend).get('/locations')).body.locations.find((l) => l.kind === 'hotel').equipment).toEqual(['koerpergewicht']);
  });

  it('Jahresrückblick: leeres Jahr funktioniert, Fehlendes wird ausgelassen', async () => {
    expect((await as(cookie).get('/wrapped?year=2025')).body).toEqual({ year: '2025', workouts: 0 });
    expect((await as(cookie).get('/wrapped?year=20x')).status).toBe(422);
    const bench = (reps) => [{ exercise_id: 'bank', set_number: 1, reps, weight_kg: 15 }];
    await train('2027-01-04', 'kraft', { sets: bench(8) });
    await train('2027-01-11', 'kraft', { sets: bench(10) });
    const year = (await as(cookie).get('/wrapped?year=2027')).body;
    expect(year).toMatchObject({ workouts: 2, active_weeks: 2, records: 1, tonnage_kg: 270 });
    expect(year.first_last[0].dates).toEqual(['2027-01-04', '2027-01-11']);
    expect(year).not.toHaveProperty('distance_m');
    expect((await as(friend).get('/wrapped?year=2027')).body.workouts).toBe(0);
  });
});
