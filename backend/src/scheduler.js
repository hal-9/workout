import { pushEnabled, sendPush, usersWithCategory } from './push.js';
import { wrappedStatus } from './wrapped.js';
import { activePlan } from './sessionExercises.js';
import { buildWeekReport } from './weekReport.js';
import { mondayOf } from 'shared';

// Geplante Pushes ohne externe Cron-Infrastruktur: stündlich prüfen, ob eine
// Sendung fällig ist. push_log (kind, period_key) verhindert Doppel-Versand
// über Neustarts. Zeitzone bewusst Europe/Berlin — die Nutzer trainieren dort.
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

export function berlinNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    weekday: get('weekday'), // 'Mon' … 'Sun'
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
  };
}

function claimPeriod(db, kind, periodKey) {
  const result = db
    .prepare('INSERT INTO push_log (kind, period_key) VALUES (?, ?) ON CONFLICT DO NOTHING')
    .run(kind, periodKey);
  return result.changes === 1;
}

// Einmal je Nutzer, Kalenderwoche und Kategorie. Neutral und ohne Körper- oder
// Ernährungswerte: eine Push-Nachricht steht auf dem Sperrbildschirm. Spätere
// Korrekturen ändern den Bericht beim nächsten Abruf, nicht die Nachricht.
async function sendWeeklyRecap(db, sundayDate) {
  const monday = mondayOf(sundayDate);
  for (const userId of usersWithCategory(db, 'weekly')) {
    const active = activePlan(db, userId);
    if (!active || !claimPeriod(db, 'weekly_recap', `${monday}:u${userId}`)) continue;
    const report = buildWeekReport(db, userId, monday);
    const total = report.plan?.planned ?? active.plan.days?.length ?? 0;
    const done = report.plan?.done ?? report.workouts;
    await sendPush(db, userId, 'weekly', {
      title: 'Dein Wochen-Recap',
      body: report.plan?.all_paused
        ? 'Diese Woche war Pause. Dein Wochenbericht ist da.'
        : `${done} von ${total} Workouts. Dein Wochenbericht ist da.`,
      url: '/woche',
    });
  }
}

async function sendWrappedAvailable(db, now) {
  for (const userId of usersWithCategory(db, 'wrapped')) {
    const status = wrappedStatus(db, userId, now);
    if (!status.available || status.seen) continue;
    await sendPush(db, userId, 'wrapped', {
      title: 'Dein Monats-Rückblick ist da 🎁',
      body: 'Workouts, Tonnage, PRs — der letzte Monat in Zahlen.',
      url: '/heute',
    });
  }
}

export async function runScheduledPushes(db, date = new Date()) {
  if (!pushEnabled()) return;
  const now = berlinNow(date);

  if (now.weekday === 'Sun' && now.hour >= 18) {
    await sendWeeklyRecap(db, now.date);
  }

  if (now.date.endsWith('-01') && now.hour >= 10 && claimPeriod(db, 'wrapped', now.date.slice(0, 7))) {
    await sendWrappedAvailable(db, date);
  }
}

export function startScheduler(db) {
  if (!pushEnabled()) return null;
  const tick = () => runScheduledPushes(db).catch(() => {});
  tick();
  const interval = setInterval(tick, CHECK_INTERVAL_MS);
  if (typeof interval.unref === 'function') interval.unref();
  return interval;
}
