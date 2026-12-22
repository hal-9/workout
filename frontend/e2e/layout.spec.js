import { expect, test } from '@playwright/test';
import { api, withFoundation } from './helpers.js';

const SCREENS = ['/heute', '/kalender', '/plan', '/fortschritt', '/woche', '/mahlzeiten', '/freunde'];

test('320 px und 150 % Schrift: nichts läuft seitlich heraus, Ziele sind groß genug', async ({ page }, info) => {
  await withFoundation(page, '2027-01-05T10:00:00Z');
  await page.request.put('/api/health/days/2027-01-05', { data: { values: { energy_kcal: 2340, protein_g: 158, sleep_min: 423 } } });
  await api(page).post('/meal-favorites', { name: 'Rührei mit Spinat und sehr langem Namen', protein_g: 24, kcal: 320, prep_minutes: 10 });
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of SCREENS) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow(), `${path} bei 320 px`).toBeLessThanOrEqual(0);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('main button, main a[href]')]
        .filter((el) => el.offsetParent && el.getBoundingClientRect().height < 43.5)
        .map((el) => `${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`)
    );
    expect.soft(small, `${path}: kleine Ziele`).toEqual([]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}${path.replace('/', '-')}.png`, fullPage: true });
    // Große Systemschrift: rem-Maße wachsen mit.
    await page.addStyleTag({ content: 'html{font-size:150% !important}' });
    expect.soft(await overflow(), `${path} mit 150 % Schrift`).toBeLessThanOrEqual(0);
  }
});

const DIALOGS = [
  ['/kalender', 'Pause eintragen'],
  ['/kalender', 'Unterwegs'],
  ['/fortschritt', 'Persönliches Ziel setzen'],
  ['/fortschritt', /Checkpoint Woche 4/],
  ['/mahlzeiten', 'Mahlzeit anlegen'],
  ['/heute', 'Weniger Zeit?'],
  ['/plan', 'Prioritäten bei wenig Zeit'],
  ['/woche', /Di 19\.01\./],
];

test('Dialoge bei 320 px im dunklen Design: passen, halten den Fokus, Escape schließt', async ({ page }, info) => {
  await withFoundation(page, '2027-01-22T10:00:00Z');
  await page.addInitScript(() => localStorage.setItem('lilief-theme', 'dark'));
  await page.setViewportSize({ width: 320, height: 640 });
  for (const [path, name] of DIALOGS) {
    await page.goto(path);
    const opener = page.getByRole('button', { name }).first();
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog, `${path} ${name}`).toBeVisible();
    await page.waitForTimeout(400);
    const box = await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const wide = [el, ...el.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > innerWidth + 1).map((n) => `${n.tagName} ${n.textContent.slice(0, 20)}`);
      const small = [...el.querySelectorAll('button, input:not([type=checkbox]), select')].filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => n.textContent.slice(0, 20) || n.tagName);
      const unnamed = [...el.querySelectorAll('input, select, textarea')].filter((n) => !n.labels?.length && !n.getAttribute('aria-label')).length;
      return { left: r.left, wide, small, unnamed, focus: el.contains(document.activeElement) };
    });
    expect.soft(box, `${path} ${name}`).toMatchObject({ wide: [], small: [], unnamed: 0, focus: true });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/d-${info.project.name}-${DIALOGS.findIndex((d) => d[1] === name)}.png` });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});
