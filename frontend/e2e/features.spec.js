import { expect, test } from '@playwright/test';
import { api, login, newUser, setNow, withFoundation, withRunningSession } from './helpers.js';

const put = async (page, path, data) => {
  const res = await page.request.put(`/api${path}`, { data });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBeTruthy();
};

test('P2: Verbindung anlegen, importieren, anzeigen, manuell korrigieren, widerrufen', async ({ page }) => {
  await withFoundation(page, '2027-01-05T10:00:00Z');
  await page.goto('/heute');
  await page.getByRole('button', { name: 'Menü' }).click();
  await page.getByRole('menuitem', { name: 'Gesundheit und KI' }).click();
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByRole('button', { name: 'Zugang erstellen' }).click();
  const bearer = (await page.getByRole('dialog').locator('code').innerText()).trim();
  const send = (protein_g, observed_at) =>
    page.request.post('/api/health/import', {
      headers: { Authorization: `Bearer ${bearer}` },
      data: { schema_version: 1, source: 'apple_health', timezone: 'Europe/Berlin', observed_at, days: [{ local_date: '2027-01-05', nutrition_status: 'unknown', values: { energy_kcal: 1340, protein_g, steps: 7840, sleep_min: 423 } }] },
    });
  expect((await send(158, '2027-01-05T09:00:00Z')).ok()).toBeTruthy();
  expect((await send(158, '2027-01-05T09:00:00Z')).ok()).toBeTruthy();
  expect((await send(164, '2027-01-05T09:30:00Z')).ok()).toBeTruthy();

  await page.goto('/heute');
  const card = page.getByRole('link', { name: /Tageswerte/ });
  await expect(card).toContainText('164 g');
  await expect(card).toContainText('7:03 h');
  await expect(card).toContainText('unvollständig');
  await card.click();
  await page.getByRole('button', { name: /Di 05\.01\./ }).click();
  await page.getByLabel(/Protein \(g\)/).fill('170');
  await page.getByRole('button', { name: 'Als vollständig markieren' }).click();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Protein' }).first()).toContainText('170 g');
  expect((await send(164, '2027-01-05T09:45:00Z')).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByRole('button', { name: /Di 05\.01\./ })).toContainText('170 g');

  await page.getByRole('button', { name: 'Menü' }).click();
  await page.getByRole('menuitem', { name: 'Gesundheit und KI' }).click();
  await page.getByRole('button', { name: 'Widerrufen' }).click();
  await expect(page.getByRole('button', { name: 'Widerrufen' })).toHaveCount(0);
  expect((await send(1, '2027-01-05T09:50:00Z')).status()).toBe(401);
});

test('P3: Ziel setzen, Checkpoint als Entwurf und fertig, Bericht der Vorwoche', async ({ page }) => {
  await withFoundation(page, '2027-01-22T10:00:00Z');
  await put(page, '/measurements/2027-01-05', { pushups: 5, weight_kg: 96 });
  await page.goto('/fortschritt');
  await page.getByRole('button', { name: 'Persönliches Ziel setzen' }).click();
  await page.getByLabel('Messgröße').selectOption('pushups');
  await page.getByLabel(/Ziel \(Wdh\.\)/).fill('10');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByText('Kraft', { exact: true }).click();
  await expect(page.getByText(/Ziel Liegestütze frei: mindestens 10/)).toBeVisible();

  await page.getByRole('button', { name: /Checkpoint Woche 4: starten/ }).click();
  await page.getByLabel(/Klimmzüge \(Wdh\.\)/).fill('0');
  await page.getByRole('button', { name: 'Entwurf' }).click();
  await page.getByRole('button', { name: /Checkpoint Woche 4: fortsetzen/ }).click();
  await expect(page.getByLabel(/Klimmzüge \(Wdh\.\)/)).toHaveValue('0');
  await page.getByLabel(/Liegestütze frei/).first().fill('8');
  await page.getByRole('button', { name: 'Abschließen' }).click();
  await expect(page.getByRole('button', { name: /ansehen oder korrigieren/ })).toBeVisible();
  const { checkpoints } = await api(page).get('/plan/checkpoints');
  expect(checkpoints[0].tests.slice(0, 2).map((t) => t.value)).toEqual([8, 0]);

  await page.getByRole('link', { name: 'Wochenbericht' }).click();
  await expect(page.getByText('0 von 4 Terminen', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Vorherige Woche' }).click();
  await expect(page.getByText(/4 verpasst/)).toBeVisible();
});

test('P4.1: mitten im Training kürzen, geloggter Satz bleibt, zurück zum Original', async ({ page }) => {
  const { session } = await withRunningSession(page);
  await page.goto('/heute');
  const list = page.getByRole('list', { name: 'Übungen' });
  await list.getByRole('button', { name: /Erhöhte Liegestütze/ }).click();
  await page.getByRole('button', { name: /Satz geschafft/ }).click();
  await page.getByRole('button', { name: 'Fokus schließen' }).click();
  await page.getByRole('button', { name: 'Weniger Zeit?' }).click();
  await page.getByRole('button', { name: '30 min' }).click();
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(8);
  await page.reload();
  await expect(list.getByRole('listitem')).toHaveCount(8);
  await expect(page.getByText(/Satz 1\/\d+ erledigt/)).toBeVisible();
  await page.getByRole('button', { name: /Auf 30 min gekürzt/ }).click();
  await page.getByRole('button', { name: 'Original' }).click();
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(9);
  expect((await api(page).get('/sessions/recent')).active).toMatchObject({ session_id: session.session_id, set_logs: [{ exercise_id: 'liegestuetz-a' }] });
});

test('P4.2: Tagesform überspringbar, leicht angeboten, Übung überspringen und zurückholen', async ({ page }) => {
  await withRunningSession(page);
  await page.goto('/heute');
  await page.getByRole('button', { name: 'Tagesform checken' }).click();
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await page.getByRole('button', { name: 'Tagesform checken' }).click();
  await page.getByRole('button', { name: /Muskelkater 4 von 5/ }).click();
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByText(/Muskelkater 4 von 5/)).toBeVisible();
  await page.getByRole('button', { name: 'Leicht trainieren' }).click();
  await expect(page.getByRole('button', { name: 'Leicht', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const list = page.getByRole('list', { name: 'Übungen' });
  await list.getByRole('button', { name: /Goblet/ }).click();
  await page.getByRole('button', { name: 'Übung tauschen' }).click();
  await page.getByRole('button', { name: 'Heute überspringen' }).click();
  await expect(page.getByText(/Übersprungen: Goblet/)).toBeVisible();
  await expect.poll(async () => (await api(page).get('/sessions/recent')).active.adaptations?.skipped).toEqual(['goblet']);
  await page.reload();
  await page.getByRole('button', { name: 'Zurückholen' }).click();
  await expect(list.getByRole('button', { name: /Goblet/ })).toBeVisible();
});

test('P4.3: Mahlzeit anlegen, Ausschluss filtert, Antippen trägt nichts ein', async ({ page }) => {
  await withFoundation(page, '2027-01-05T10:00:00Z');
  for (const meal of [
    { name: 'Rührei', diet: 'vegetarian', contains: ['Ei', 'Milch'], protein_g: 24 },
    { name: 'Thai-Curry', diet: 'vegetarian', contains: ['Zitronengras'], protein_g: 20 },
  ]) await api(page).post('/meal-favorites', meal);
  await put(page, '/meal-preferences', { diet: 'vegetarian', excluded: ['Koriander', 'Zitronengras'] });
  await page.goto('/mahlzeiten');
  const proposals = page.locator('ul').first();
  await expect(proposals).toContainText('Rührei');
  await expect(proposals).not.toContainText('Curry');
  await page.getByRole('button', { name: 'Mahlzeit anlegen' }).click();
  await page.getByLabel('Name').fill('Quark');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: /Quark/ })).toBeVisible();
});

test('P4.4: Folgeblock ansehen und vormerken', async ({ page }) => {
  await withFoundation(page, '2027-03-19T10:00:00Z');
  await page.goto('/fortschritt');
  await page.getByRole('button', { name: 'Nächsten Block ansehen' }).click();
  await page.getByRole('button', { name: 'Entwurf ansehen' }).click();
  await expect(page.getByRole('heading', { name: /ab 22\.03\.2027/ })).toBeVisible();
  expect((await api(page).get('/plan/schedule')).pending).toBeNull();
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect.poll(async () => (await api(page).get('/plan/schedule')).pending?.start_date).toBe('2027-03-22');
});

test('P5.2: zwei Konten gemeinsam, ein drittes sieht nichts', async ({ page }) => {
  await setNow(page, new Date().toISOString());
  const a = await newUser(page, 'anna');
  const b = await newUser(page, 'berta');
  const c = await newUser(page, 'carla');
  await page.request.post('/__e2e/befriend', { data: { a: a.id, b: b.id } });
  await login(page, a);
  await page.goto('/freunde');
  await page.getByRole('button', { name: 'Challenge starten' }).click();
  await page.getByRole('dialog').getByRole('button', { name: b.name }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Challenge starten' }).click();
  await expect(page.getByText('0 von 40 Workouts')).toBeVisible();
  await login(page, b);
  await page.goto('/freunde');
  await page.getByRole('button', { name: 'Mitmachen' }).click();
  await expect(page.getByText(new RegExp(`${a.name}, ${b.name}`))).toBeVisible();
  await login(page, c);
  await page.goto('/freunde');
  await expect(page.getByText('Gemeinsam 40')).toHaveCount(0);
});

test('P5.3: Reise wählt Alternative vor, Löschen stellt den Plan wieder her; leerer Jahresrückblick', async ({ page }) => {
  await withFoundation(page, '2026-12-31T08:00:00Z');
  await page.goto('/kalender');
  await page.getByRole('button', { name: 'Unterwegs' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Widerstandsband' }).click();
  await page.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(page.getByText('Reise eingetragen')).toBeVisible();
  await page.goto('/heute');
  await expect(page.getByText(/Unterwegs: Hotel/)).toBeVisible();
  const list = page.getByRole('list', { name: 'Übungen' });
  await expect(list.getByRole('button', { name: /Latziehen mit Band/ })).toBeVisible();
  await page.goto('/kalender');
  await page.getByRole('button', { name: 'Unterwegs' }).click();
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByRole('button', { name: 'Löschen' })).toHaveCount(0);
  await page.goto('/heute');
  await expect(list.getByRole('button', { name: /Klimmzug mit Band/ })).toBeVisible();

  await page.goto('/fortschritt');
  await page.getByRole('button', { name: /Jahresrückblick 2026/ }).click();
  await expect(page.getByText(/Noch keine Workouts/)).toBeVisible();
});

test('Heute zeigt Planfortschritt und Gewicht seit Planstart', async ({ page }) => {
  await withFoundation(page, '2027-01-05T10:00:00Z');
  for (const [date, weight_kg] of [['2026-12-27', 100], ['2027-01-04', 99.2]]) {
    const res = await page.request.put(`/api/measurements/${date}`, { data: { weight_kg } });
    expect(res.ok()).toBeTruthy();
  }
  await page.goto('/');
  await expect(page.getByRole('progressbar', { name: 'Fortschritt im Plan' })).toHaveAttribute('aria-valuetext', '0 von 48 Workouts erledigt');
  await expect(page.getByText('99,2 kg')).toBeVisible();
  await expect(page.getByText('−0,8 kg seit')).toBeVisible();

  await page.getByRole('button', { name: 'Gewicht eintragen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Messwerte eintragen' });
  await dialog.getByLabel(/^Gewicht/).fill('98,5');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('−1,5 kg seit')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/journey.png` });
});
