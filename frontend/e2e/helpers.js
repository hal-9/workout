import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { addDays, localDateOf, mondayOf } from 'shared';

export const foundation = () =>
  JSON.parse(readFileSync(new URL('../../backend/test/fixtures/foundation.v2.json', import.meta.url), 'utf8'));

export const v1Plan = () => ({
  schema_version: 1,
  name: 'Alt',
  days: [
    {
      key: 'ganz',
      name: 'Ganzkörper Alt',
      focus: '',
      exercises: [
        { id: 'pu', name: 'Liegestütze', muscle: 'Brust', type: 'bw', sets: 2, target_reps: '8-12', target_seconds: null, default_weight_kg: null, cue: '', video_query: '' },
      ],
    },
  ],
});

let seq = 0;
export async function newUser(page, prefix = 'test') {
  const n = `${Date.now()}${seq++}`;
  const account = { name: `${prefix}${n}`.slice(0, 30), email: `${prefix}${n}@example.com`, password: 'platzhalter1' };
  const user = await (await page.request.post('/__e2e/user', { data: account })).json();
  return { ...account, id: user.id };
}

/** Server- und Browseruhr zusammen stellen. */
export async function setNow(page, iso) {
  await page.request.post('/__e2e/now', { data: { now: iso } });
  await page.clock.setFixedTime(new Date(iso));
}

export async function login(page, account) {
  await page.context().clearCookies();
  const res = await page.request.post('/api/login', { data: { email: account.email, password: account.password } });
  expect(res.ok()).toBeTruthy();
}

export const api = (page) => ({
  get: async (path) => (await page.request.get(`/api${path}`)).json(),
  post: async (path, data) => {
    const res = await page.request.post(`/api${path}`, { data, headers: { 'X-Plan-Schema': '2' } });
    expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBeTruthy();
    return res.json();
  },
});

/** Konto mit Foundation-Plan, der am 28.12.2026 startet. */
export async function withFoundation(page, now) {
  const account = await newUser(page);
  await setNow(page, '2026-12-20T10:00:00Z');
  await login(page, account);
  await api(page).post('/plan', foundation());
  await setNow(page, now);
  return account;
}

/**
 * Plan ab Montag dieser Woche, echte Uhr, eine Einheit läuft schon. Für
 * Abläufe, in denen Zeitstempel aus der Datenbank (immer echte Zeit) zählen.
 */
export async function withRunningSession(page, day_key = 'kraft') {
  const account = await newUser(page);
  const now = new Date();
  await page.request.post('/__e2e/now', { data: { now: now.toISOString() } });
  await login(page, account);
  const monday = mondayOf(localDateOf(now, 'Europe/Berlin'));
  const { plan_id } = await api(page).post('/plan', { ...foundation(), start_date: monday });
  const { slots } = await api(page).get(`/plan/slots?from=${monday}&to=${addDays(monday, 6)}`);
  const scheduled_date = slots.find((s) => s.day_key === day_key).date;
  const session = await api(page).post('/sessions', { plan_id, scheduled_date, day_key, mode: 'normal' });
  return { account, session, plan_id, monday };
}
