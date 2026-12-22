import { expect, test } from '@playwright/test';
import { api, login, newUser, setNow, v1Plan, withFoundation, withRunningSession } from './helpers.js';

const TUESDAY = '2026-12-29T11:00:00Z';
const MONDAY = '2026-12-28T09:00:00Z';

test('v1: starten, Satz loggen, abschließen', async ({ page }) => {
  const account = await newUser(page);
  await setNow(page, new Date().toISOString());
  await login(page, account);
  await api(page).post('/plan', v1Plan());
  await page.goto('/heute');
  await page.getByRole('button', { name: /Workout starten/ }).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active?.set_logs.length).toBe(1);
});

test('v2 vor dem Start: Countdown, alter Plan bleibt', async ({ page }) => {
  await withFoundation(page, '2026-12-22T10:00:00Z');
  await page.goto('/heute');
  await expect(page.getByText(/Startet am Mo/)).toBeVisible();
});

test('P1.2: Heute, Kalender und Fortschritt zeigen Dienstag Ausdauer', async ({ page }) => {
  await withFoundation(page, TUESDAY);
  await page.goto('/heute');
  await expect(page.getByRole('heading', { name: /Ausdauer und Beweglichkeit/ })).toBeVisible();
  await page.goto('/kalender');
  await expect(page.getByRole('listitem').filter({ hasText: 'Als Nächstes' })).toContainText('Ausdauer');
  await expect(page.getByRole('listitem').first()).toContainText('Ganzkörper A');
  await page.goto('/fortschritt');
  await expect(page.getByText('Heute · Ausdauer und Beweglichkeit')).toBeVisible();
  await page.goto('/heute');
  await page.getByRole('button', { name: /Workout wechseln/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Ganzkörper A/ }).click();
  await expect(page.getByRole('heading', { name: /Ganzkörper A/ })).toBeVisible();
});

test('Modi: Normal, Leicht, Kurz und Zeitbudget 45 min', async ({ page }) => {
  await withFoundation(page, MONDAY);
  await page.goto('/heute');
  const list = page.getByRole('list', { name: 'Übungen' });
  await expect(list.getByRole('listitem')).toHaveCount(9);
  await page.getByRole('button', { name: 'Kurz', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await page.getByRole('button', { name: 'Leicht', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(9);
  await page.getByRole('button', { name: 'Normal', exact: true }).click();
  await page.getByRole('button', { name: 'Weniger Zeit?' }).click();
  await page.getByRole('button', { name: '45 min' }).click();
  await expect(page.getByText(/Entfällt:/)).toBeVisible();
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByRole('button', { name: /Auf 45 min gekürzt/ })).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(8);
});

// Erst nach dem Neuladen steuert der Service Worker die Seite — vorher greift
// setOffline nicht auf alle Anfragen.
async function openControlled(page) {
  await page.goto('/heute');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Session verwerfen' })).toBeVisible();
}

const row = (page, name) => page.getByRole('list', { name: 'Übungen' }).getByRole('button', { name });

test('P1.1: Satz und letzte Korrektur offline, Reload, genau ein Abschluss nach Verbindung', async ({ page, context }) => {
  const { session } = await withRunningSession(page);
  await openControlled(page);

  await context.setOffline(true);
  await row(page, /Erhöhte Liegestütze/).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await expect(page.getByText(/1 Änderung auf diesem Gerät/)).toBeVisible();
  await page.reload();
  // Kaltstart ohne Netz: der Satz ist da, der Fokus kommt zurück.
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await expect(page.getByText(/Satz 1\/\d+ erledigt/)).toBeVisible();
  await row(page, /Erhöhte Liegestütze/).click();
  await page.getByRole('button', { name: /^Satz 1/ }).click();
  await page.getByRole('spinbutton', { name: 'Wiederholungen' }).press('ArrowUp');
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await page.getByRole('button', { name: 'Workout abschließen' }).click();
  await expect(page.getByText(/wartet auf eine Verbindung/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/wartet auf eine Verbindung/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Übungen' })).toHaveCount(0);

  let finishes = 0;
  page.on('request', (r) => r.url().endsWith('/finish') && (finishes += 1));
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: 'Zur Auswertung', exact: true })).toBeVisible();
  const recent = await api(page).get('/sessions/recent');
  expect(recent.active).toBeNull();
  expect(recent.sessions.filter((s) => s.session_id === session.session_id)).toHaveLength(1);
  const { summary } = await api(page).get(`/sessions/${session.session_id}/summary`);
  expect(summary.exercises.map((e) => [e.exercise_id, e.sets.map((s) => s.reps)])).toEqual([['liegestuetz-a', [7]]]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Zur Auswertung', exact: true })).toHaveCount(0);
  expect(finishes).toBe(1);
});

test('Zweiter Tab: beide spielen dieselbe Warteschlange ab, der Server sieht jeden Satz einmal', async ({ page, context }) => {
  const { session } = await withRunningSession(page);
  await openControlled(page);
  const second = await context.newPage();
  await second.goto('/heute');
  await expect(second.getByRole('button', { name: 'Session verwerfen' })).toBeVisible();
  await context.setOffline(true);
  await row(page, /Erhöhte Liegestütze/).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await expect(page.getByText(/1 Änderung auf diesem Gerät/)).toBeVisible();
  const sent = [];
  context.on('request', (r) => r.url().endsWith('/sets') && sent.push(r.url()));
  await context.setOffline(false);
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active.set_logs.length).toBe(1);
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(1);
  void session;
});

test('Accountwechsel: fremde Warteschlange wird weder gezeigt noch gesendet', async ({ page, context }) => {
  const { account } = await withRunningSession(page);
  await openControlled(page);
  await context.setOffline(true);
  await row(page, /Erhöhte Liegestütze/).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await expect(page.getByText(/1 Änderung auf diesem Gerät/)).toBeVisible();
  await page.goto('about:blank');
  await context.setOffline(false);

  const other = await newUser(page, 'zweite');
  await login(page, other);
  await page.goto('/heute');
  await expect(page.getByText(/Kein aktiver Plan/)).toBeVisible();
  await expect(page.getByText(/Änderungen|Ganzkörper/)).toHaveCount(0);

  await login(page, account);
  await page.goto('/heute');
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active.set_logs.length).toBe(1);
});

test('Pause: Vorschau, Bestätigung, Woche ohne 0 %', async ({ page }) => {
  await withFoundation(page, MONDAY);
  await page.goto('/kalender');
  await page.getByRole('button', { name: 'Pause eintragen' }).click();
  await page.getByLabel('Bis einschließlich').fill('2027-01-03');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByText(/Danach weiter mit Ganzkörper A/)).toBeVisible();
  await page.getByRole('button', { name: 'Pause bestätigen' }).click();
  await expect(page.getByText('Pausiert').first()).toBeVisible();
  await page.goto('/heute');
  await expect(page.getByText('Diese Woche pausiert')).toBeVisible();
  await page.goto('/fortschritt');
  await expect(page.getByText('Diese Woche: Pausiert')).toBeVisible();
});

test('Übungsnotiz bleibt nach Reload', async ({ page }) => {
  await withFoundation(page, MONDAY);
  await page.goto('/heute');
  await page.getByRole('button', { name: /Details zu Brustdehnung/ }).click();
  await page.getByRole('button', { name: 'Notiz oder Geräteeinstellung' }).click();
  await page.getByLabel(/Notiz \(nur für dich/).fill('Türrahmen links');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Türrahmen links')).toBeVisible();
  await expect.poll(async () => (await api(page).get('/exercise-notes')).notes.length).toBe(1);
  await page.reload();
  await page.getByRole('button', { name: /Details zu Brustdehnung/ }).click();
  await expect(page.getByText('Türrahmen links')).toBeVisible();
});

test('Laufendes Intervall übersteht einen Reload', async ({ page }) => {
  await withRunningSession(page, 'ausdauer');
  await page.goto('/heute');
  await page.getByRole('button', { name: 'Intervalle starten' }).click();
  await expect(page.getByText(/Runde 1\//)).toBeVisible();
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active?.interval_progress).toHaveLength(1);
  await page.reload();
  await expect(page.getByText(/Runde 1\//)).toBeVisible();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByText(/pausiert/)).toBeVisible();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText(/pausiert/)).toHaveCount(0);
});

test('PWA-Update: Warteschlange und Cache der alten Version', async ({ page }) => {
  const { account, session } = await withRunningSession(page);
  await page.goto('/icons/icon-192.png');
  await page.evaluate(
    async ({ userId, sessionId }) => {
      await (await caches.open('workbox-precache-v2-alt')).put('/assets/alt.js', new Response('alt'));
      localStorage.setItem('lilief-cache:plan', '{"kaputt":');
      const db = await new Promise((ok, bad) => {
        const req = indexedDB.open('workout-offline-queue', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('set-upserts', { keyPath: 'key' });
        req.onsuccess = () => ok(req.result);
        req.onerror = () => bad(req.error);
      });
      const entry = (exercise_id, set_number, owner) => ({
        key: `${sessionId}:${exercise_id}:${set_number}`,
        rev: `${Date.now()}-alt`,
        userId: owner,
        sessionId,
        operation: 'upsert',
        payload: { exercise_id, set_number, reps: 8, weight_kg: null, duration_s: null },
      });
      const tx = db.transaction('set-upserts', 'readwrite');
      tx.objectStore('set-upserts').put(entry('liegestuetz-a', 1, userId));
      tx.objectStore('set-upserts').put(entry('liegestuetz-a', 2, undefined));
      await new Promise((ok) => (tx.oncomplete = ok));
      db.close();
    },
    { userId: account.id, sessionId: session.session_id }
  );
  await page.goto('/heute');
  // Der eigene alte Satz kommt an; der ohne Konto bleibt liegen und wird gezeigt.
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active.set_logs.map((s) => s.set_number)).toEqual([1]);
  await expect(page.getByRole('alert')).toContainText('nicht gespeichert');
  await expect(page.getByRole('button', { name: 'Session verwerfen' })).toBeVisible();
});

test('Abmelden räumt private Ansichten weg', async ({ page }) => {
  await withFoundation(page, '2027-01-05T10:00:00Z');
  await page.goto('/heute');
  await expect(page.getByRole('list', { name: 'Übungen' })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lilief-cache:')).length)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Menü' }).click();
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abmelden' }).click();
  await expect(page).toHaveURL(/login/);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lilief-cache:')))).toEqual([]);
});

test('v1: Rückgängig, Übung tauschen und zurück, Session verwerfen', async ({ page }) => {
  await login(page, await newUser(page));
  await setNow(page, new Date().toISOString());
  await api(page).post('/plan', v1Plan());
  await page.goto('/heute');
  const list = page.getByRole('list', { name: 'Übungen' });
  const active = async () => (await api(page).get('/sessions/recent')).active;
  await row(page, /Liegestütze/).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await expect.poll(async () => (await active())?.set_logs.length).toBe(1);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await active())?.set_logs.length).toBe(0);

  await row(page, /Liegestütze/).click();
  await page.getByRole('button', { name: 'Übung tauschen' }).click();
  await page.getByRole('dialog').last().locator('li button, button[data-pick]').first().click();
  await expect.poll(async () => (await active())?.adaptations?.replaced?.length).toBe(1);
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await expect(list).toContainText('statt Liegestütze');

  await list.getByRole('button').first().click();
  await page.getByRole('button', { name: 'Übung tauschen' }).click();
  await page.getByRole('button', { name: /Original/ }).click();
  await expect.poll(async () => (await active())?.adaptations?.replaced).toEqual([]);
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await expect(list).not.toContainText('statt Liegestütze');

  await page.getByRole('button', { name: 'Session verwerfen' }).click();
  await page.getByRole('button', { name: 'Wirklich verwerfen?' }).click();
  await expect(page.getByRole('button', { name: /Workout starten/ })).toBeVisible();
  expect(await active()).toBeNull();
});
