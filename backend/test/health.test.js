import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { setupTestApp } from './helpers.js';

// Synthetische Werte wie im Beispielrequest der Doku.
const payload = (over = {}) => ({
  schema_version: 1,
  source: 'apple_health',
  timezone: 'Europe/Berlin',
  observed_at: '2027-01-05T07:15:00Z',
  days: [
    {
      local_date: '2027-01-04',
      nutrition_status: 'unknown',
      values: { energy_kcal: 2340, protein_g: 158, weight_kg: 95.8, steps: 7840, sleep_min: 423 },
    },
  ],
  ...over,
});
const METRICS = ['energy_kcal', 'protein_g', 'weight_kg', 'steps', 'sleep_min'];

describe('Tageswerte und Health-Import', () => {
  let app;
  let db;
  let cookie;
  let other;
  let access;
  const as = (c) => ({
    get: (url) => request(app).get(`/api${url}`).set('Cookie', c),
    post: (url, body) => request(app).post(`/api${url}`).set('Cookie', c).send(body),
    put: (url, body) => request(app).put(`/api${url}`).set('Cookie', c).send(body),
    del: (url, body) => request(app).delete(`/api${url}`).set('Cookie', c).send(body),
  });
  const login = async (email, password) =>
    (await request(app).post('/api/login').send({ email, password })).headers['set-cookie'][0];
  const send = (body, bearer = access) => {
    const req = request(app).post('/api/health/import');
    if (bearer) req.set('Authorization', `Bearer ${bearer}`);
    return req.send(body);
  };
  const day = async (date = '2027-01-04', c = cookie) => (await as(c).get(`/health/days?from=${date}&to=${date}`)).body.days[0];

  beforeEach(async () => {
    process.env.TEST_NOW = '2027-01-05T10:00:00Z';
    ({ app, db } = setupTestApp());
    cookie = await login('tuncay@example.com', 'password1');
    other = await login('partnerin@example.com', 'password2');
    access = (await as(cookie).post('/health/connections', { metrics: METRICS })).body.token;
  });
  afterEach(() => {
    delete process.env.TEST_NOW;
    delete process.env.FEATURE_HEALTH_IMPORT;
  });

  it('Abnahme P2: zweimal posten, Korrektur auf 164 g, manuell gewinnt, fremdes Konto sieht nichts', async () => {
    expect((await send(payload())).body).toEqual({ accepted: 6, unchanged: 0, stale: 0 });
    expect((await send(payload())).body).toEqual({ accepted: 0, unchanged: 6, stale: 0 });
    expect((await day()).metrics.protein_g.value).toBe(158);

    const fixed = payload({ observed_at: '2027-01-05T09:00:00Z' });
    fixed.days[0].values.protein_g = 164;
    expect((await send(fixed)).body).toEqual({ accepted: 1, unchanged: 5, stale: 0 });
    expect((await day()).metrics.protein_g).toMatchObject({ value: 164, source: 'apple_health' });
    expect((await day()).metrics.energy_kcal.value).toBe(2340);

    await as(cookie).put('/health/days/2027-01-04', { values: { protein_g: 170 }, nutrition_status: 'complete' });
    const again = payload({ observed_at: '2027-01-05T09:30:00Z' });
    await send(again);
    const d = await day();
    expect(d.metrics.protein_g).toMatchObject({ value: 170, source: 'manual', imported: { value: 158 } });
    expect(d.nutrition).toEqual({ status: 'complete', source: 'manual' });
    // Manuellen Wert löschen: der Import wird wieder sichtbar.
    await as(cookie).put('/health/days/2027-01-04', { values: { protein_g: null } });
    expect((await day()).metrics.protein_g).toMatchObject({ value: 158, source: 'apple_health' });

    expect((await day('2027-01-04', other)).metrics).toEqual({});
  });

  it('ältere Lieferung ignorieren, Widerspruch bei gleichem Stand ist 409 ohne Teilimport', async () => {
    await send(payload());
    const older = payload({ observed_at: '2027-01-05T06:00:00Z' });
    older.days[0].values = { protein_g: 90 };
    expect((await send(older)).body).toEqual({ accepted: 0, unchanged: 0, stale: 2 });
    const clash = payload();
    clash.days[0].values = { energy_kcal: 2340, sleep_min: 1, protein_g: 1 };
    clash.days.unshift({ local_date: '2027-01-03', values: { steps: 5 } });
    expect((await send(clash)).status).toBe(409);
    expect((await day('2027-01-03')).metrics).toEqual({});
    expect((await day()).metrics.protein_g.value).toBe(158);
  });

  it('Zugang: ohne, falsch, abgelaufen, widerrufen, falscher Scope; Cookie reicht nicht', async () => {
    expect((await send(payload(), null)).status).toBe(401);
    expect((await send(payload(), 'falsch')).status).toBe(401);
    expect((await as(cookie).post('/health/import', payload())).status).toBe(401);

    const narrow = (await as(cookie).post('/health/connections', { metrics: ['steps'] })).body;
    const denied = await send(payload(), narrow.token);
    expect(denied.status).toBe(403);
    expect(denied.body.details[0].path).toEqual(['days', 0, 'values', 'energy_kcal']);
    expect((await day()).metrics).toEqual({});

    expect((await as(other).del(`/health/connections/${narrow.id}`)).status).toBe(404);
    expect((await as(cookie).del(`/health/connections/${narrow.id}`)).status).toBe(200);
    expect((await send(payload(), narrow.token)).status).toBe(401);

    process.env.TEST_NOW = '2027-12-05T10:00:00Z';
    expect((await send(payload())).status).toBe(401);
  });

  it('das Verbindungs-Token liest nichts und liegt nirgends im Klartext', async () => {
    for (const url of ['/health/days?from=2027-01-04&to=2027-01-04', '/me', '/export']) {
      expect((await request(app).get(`/api${url}`).set('Authorization', `Bearer ${access}`)).status).toBe(401);
    }
    const row = db.prepare('SELECT * FROM health_connections').get();
    expect(JSON.stringify(row)).not.toContain(access);
    const list = JSON.stringify((await as(cookie).get('/health/connections')).body);
    expect(list).not.toContain(access);
    expect(list).not.toContain(row.token_digest);
  });

  it('strenges Schema: 422 mit Feldpfad, nie ein Teilimport', async () => {
    const bad = async (change, path) => {
      const body = payload();
      change(body);
      const res = await send(body);
      expect(res.status).toBe(422);
      if (path) expect(res.body.details.map((d) => d.path.join('.'))).toContain(path);
    };
    await bad((b) => (b.user_id = 2));
    await bad((b) => (b.schema_version = 2), 'schema_version');
    await bad((b) => (b.days[0].values.protein_g = null), 'days.0.values.protein_g');
    await bad((b) => (b.days[0].values.steps = 1.5), 'days.0.values.steps');
    await bad((b) => (b.days[0].values.sleep_min = 1441), 'days.0.values.sleep_min');
    await bad((b) => (b.days[0].values.weight_kg = 0), 'days.0.values.weight_kg');
    await bad((b) => (b.days[0].local_date = '2027-02-29'), 'days.0.local_date');
    await bad((b) => (b.days[0].local_date = '2027-01-06'), 'days.0.local_date');
    await bad((b) => b.days.push(structuredClone(b.days[0])), 'days.1.local_date');
    await bad((b) => (b.days = Array.from({ length: 5 }, (_, i) => ({ local_date: `2027-01-0${i + 1}`, values: {} }))), 'days');
    await bad((b) => (b.timezone = 'Mars/Olympus'), 'timezone');
    await bad((b) => (b.observed_at = '2027-02-01T00:00:00Z'), 'observed_at');
    expect((await day()).metrics).toEqual({});
    const huge = await send({ ...payload(), padding: 'x'.repeat(20000) });
    expect(huge.status).toBe(413);
  });

  it('Import löschen nur mit Bestätigung und nur eigene; manuelle Werte bleiben', async () => {
    await send(payload());
    await as(cookie).put('/measurements/2027-01-04', { weight_kg: 95.1 });
    expect((await day()).metrics.weight_kg).toMatchObject({ value: 95.1, source: 'manual', imported: { value: 95.8 } });
    expect((await as(cookie).del('/health/imports/apple_health', {})).status).toBe(422);
    expect((await as(other).del('/health/imports/apple_health', { confirm: true })).body.deleted).toBe(0);
    expect((await as(cookie).del('/health/imports/apple_health', { confirm: true, metric: 'steps' })).body.deleted).toBe(1);
    expect((await as(cookie).del('/health/imports/apple_health', { confirm: true })).body.deleted).toBe(4);
    expect((await day()).metrics).toEqual({ weight_kg: expect.objectContaining({ value: 95.1 }) });
  });

  it('Quelle abschalten gilt ab dem Tag der Änderung', async () => {
    await send(payload({ days: [{ local_date: '2027-01-04', values: { steps: 1 } }, { local_date: '2027-01-05', values: { steps: 2 } }] }));
    await as(cookie).put('/health/settings', { disabled_sources: ['apple_health'] });
    expect((await day('2027-01-04')).metrics.steps.value).toBe(1);
    expect((await day('2027-01-05')).metrics.steps).toBeUndefined();
  });

  it('Schalter aus: kein Import, Daten bleiben lesbar und löschbar', async () => {
    await send(payload());
    process.env.FEATURE_HEALTH_IMPORT = 'off';
    expect((await send(payload())).status).toBe(503);
    expect((await as(cookie).post('/health/connections', { metrics: METRICS })).status).toBe(503);
    expect((await day()).metrics.steps.value).toBe(7840);
    expect((await as(cookie).get('/features')).body).toMatchObject({ health_import: false, challenges: true });
  });

  it('manuelle Messwerte: echte Daten, positive Körperwerte, 0 Klimmzüge; Altfehler markiert und ausgeschlossen', async () => {
    const put = async (date, body) => (await as(cookie).put(`/measurements/${date}`, body)).status;
    expect(await put('2027-02-29', { pullups: 1 })).toBe(422);
    expect(await put('2027-02-31', { pullups: 1 })).toBe(422);
    expect(await put('2027-01-04', { weight_kg: 0 })).toBe(422);
    expect(await put('2027-01-04', { waist_cm: 0 })).toBe(422);
    expect(await put('2027-01-04', { pullups: 0 })).toBe(200);
    db.prepare("INSERT INTO measurements (user_id, local_date, weight_kg) VALUES (1, '2027-01-02', 0), (1, '2026-02-31', 90)").run();
    const rows = (await as(cookie).get('/measurements')).body.measurements;
    expect(rows.find((r) => r.local_date === '2027-01-02').invalid).toEqual(['weight_kg']);
    expect(rows.find((r) => r.local_date === '2026-02-31').invalid).toEqual(['local_date']);
    expect(rows.find((r) => r.local_date === '2027-01-04').invalid).toBeUndefined();
    const d = await day('2027-01-02');
    expect(d.metrics.weight_kg).toBeUndefined();
    expect(d.invalid).toEqual([{ metric: 'weight_kg', source: 'manual', value: 0 }]);
  });

  it('Export enthält Werte, Quellen und Einstellungen, aber keine Geheimnisse', async () => {
    await send(payload());
    await as(cookie).put('/health/settings', { disabled_sources: [] });
    const { body } = await as(cookie).get('/export');
    expect(body.health.values).toHaveLength(5);
    expect(body.health.settings).toHaveLength(1);
    const text = JSON.stringify(body);
    expect(text).not.toContain(access);
    expect(text).not.toContain('digest');
  });

  it('Freunde-, Partner- und Rückblick-Antworten enthalten keine privaten Werte', async () => {
    await send(payload());
    await as(cookie).put('/exercise-notes/bank', { note: 'geheime-notiz' });
    for (const url of ['/partner/progress?user_id=1', '/friends', '/friends/activity', '/users']) {
      const res = await as(other).get(url);
      expect(JSON.stringify(res.body)).not.toMatch(/protein|kcal|sleep|weight_kg|geheime-notiz|95\.8|7840/);
    }
    expect(JSON.stringify((await as(cookie).get('/wrapped?month=2027-01')).body)).not.toMatch(/protein|95\.8|sleep/);
  });
});
