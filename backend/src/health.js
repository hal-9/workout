import crypto from 'node:crypto';
import { z } from 'zod';
import { HEALTH_METRIC_KEYS, HEALTH_METRICS, NUTRITION_KEYS, validHealthValue } from 'shared/healthMetrics';
import { dayNumber, isIsoDate, isoFromDayNumber, localDateOf } from 'shared';
import { hashToken } from './auth.js';
import { nowMs } from './planSchedule.js';

// Private Tageswerte. Eine Lesestelle (readDays) für Messprotokoll, Heute,
// Wochenbericht und Export: je Tag und Metrik genau ein Wert, manuell vor
// Import, nie addiert.

export const IMPORT_SOURCES = ['apple_health'];
export const MANUAL = 'manual';
const BODY_MANUAL = ['weight_kg', 'waist_cm', 'steps']; // liegen in measurements

const isoDate = z.string().refine(isIsoDate, 'Kein gültiges Datum');
const metricValue = (metric) => z.number().refine((v) => validHealthValue(metric, v), `Außerhalb des gültigen Bereichs für ${metric}`);

export const manualDaySchema = z
  .object({
    values: z
      .object(Object.fromEntries([...NUTRITION_KEYS, 'sleep_min'].map((k) => [k, metricValue(k).nullable().optional()])))
      .strict()
      .optional(),
    nutrition_status: z.enum(['partial', 'complete']).nullable().optional(),
  })
  .strict();

export const connectionSchema = z
  .object({
    label: z.string().trim().min(1).max(60).default('iPhone-Kurzbefehl'),
    metrics: z.array(z.enum(HEALTH_METRIC_KEYS)).min(1),
    expires_days: z.number().int().min(1).max(365).default(180),
  })
  .strict();

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const importSchema = z
  .object({
    schema_version: z.literal(1),
    source: z.enum(IMPORT_SOURCES),
    timezone: z.string().max(60).refine(validTimeZone, 'Unbekannte Zeitzone'),
    observed_at: z.string().datetime({ offset: true }), // iOS schreibt den Zeitversatz aus
    days: z
      .array(
        z
          .object({
            local_date: isoDate,
            nutrition_status: z.enum(['unknown', 'partial', 'complete']).optional(),
            // Kein null: eine fehlende Berechtigung darf nichts löschen.
            values: z.object(Object.fromEntries(HEALTH_METRIC_KEYS.map((k) => [k, metricValue(k).optional()]))).strict(),
          })
          .strict()
      )
      .min(1)
      .max(4),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (!validTimeZone(body.timezone)) return; // schon als Feldfehler gemeldet
    const now = nowMs();
    if (Date.parse(body.observed_at) > now + 10 * 60 * 1000) {
      ctx.addIssue({ code: 'custom', path: ['observed_at'], message: 'Liegt in der Zukunft' });
    }
    const today = localDateOf(now, body.timezone);
    const seen = new Set();
    body.days.forEach((day, i) => {
      if (day.local_date > today) ctx.addIssue({ code: 'custom', path: ['days', i, 'local_date'], message: 'Liegt in der Zukunft' });
      if (seen.has(day.local_date)) ctx.addIssue({ code: 'custom', path: ['days', i, 'local_date'], message: 'Tag doppelt' });
      seen.add(day.local_date);
    });
  });

// ---- Einstellungen ----

export const settingsSchema = z
  .object({ disabled_sources: z.array(z.enum(IMPORT_SOURCES)).max(10) })
  .strict();

function settingsHistory(db, userId) {
  return db
    .prepare('SELECT valid_from, settings_json FROM health_settings WHERE user_id = ? ORDER BY valid_from ASC')
    .all(userId)
    .map((r) => ({ valid_from: r.valid_from, ...JSON.parse(r.settings_json) }));
}

export function healthSettings(db, userId, date) {
  return settingsHistory(db, userId).findLast((s) => s.valid_from <= date) ?? { valid_from: null, disabled_sources: [] };
}

export function saveHealthSettings(db, userId, settings, today) {
  db.prepare(
    `INSERT INTO health_settings (user_id, valid_from, settings_json) VALUES (?, ?, ?)
     ON CONFLICT (user_id, valid_from) DO UPDATE SET settings_json = excluded.settings_json`
  ).run(userId, today, JSON.stringify(settings));
}

// ---- Lesen ----

/**
 * Tage von/bis (inklusive). Je Metrik { value, source, observed_at, imported }
 * oder kein Eintrag (= unbekannt; 0 ist ein Wert). Fehlerhafte Altwerte stehen
 * unter `invalid` und zählen nirgends mit.
 */
export function readDays(db, userId, from, to) {
  const days = new Map();
  for (let n = dayNumber(from); n <= dayNumber(to); n += 1) {
    const date = isoFromDayNumber(n);
    days.set(date, { local_date: date, metrics: {}, nutrition: { status: 'unknown', source: null }, invalid: [] });
  }
  const history = settingsHistory(db, userId);
  const disabled = (date, source) =>
    source !== MANUAL && Boolean(history.findLast((s) => s.valid_from <= date)?.disabled_sources.includes(source));

  // Aufrufreihenfolge: Import zuerst, manuell danach — manuell gewinnt.
  const put = (date, metric, entry) => {
    const day = days.get(date);
    if (!day) return;
    if (!validHealthValue(metric, entry.value)) {
      day.invalid.push({ metric, source: entry.source, value: entry.value });
      return;
    }
    const before = day.metrics[metric];
    day.metrics[metric] =
      before && before.source !== MANUAL
        ? { ...entry, imported: { value: before.value, source: before.source, observed_at: before.observed_at } }
        : { ...entry, ...(before?.imported && { imported: before.imported }) };
  };

  const rows = db
    .prepare(
      `SELECT local_date, metric, source, value, observed_at FROM health_daily_values
       WHERE user_id = ? AND local_date BETWEEN ? AND ? ORDER BY source = 'manual' ASC`
    )
    .all(userId, from, to);
  for (const r of rows) {
    if (!disabled(r.local_date, r.source)) put(r.local_date, r.metric, { value: r.value, source: r.source, observed_at: r.observed_at });
  }

  const bodyweights = db
    .prepare("SELECT date, value FROM max_tests WHERE user_id = ? AND kind = 'bodyweight' AND date BETWEEN ? AND ? ORDER BY id ASC")
    .all(userId, from, to);
  for (const r of bodyweights) put(r.date, 'weight_kg', { value: r.value, source: MANUAL, observed_at: null });

  const manual = db
    .prepare(`SELECT local_date, updated_at, ${BODY_MANUAL.join(', ')} FROM measurements WHERE user_id = ? AND local_date BETWEEN ? AND ?`)
    .all(userId, from, to);
  for (const r of manual) {
    for (const metric of BODY_MANUAL) {
      if (r[metric] != null) put(r.local_date, metric, { value: r[metric], source: MANUAL, observed_at: `${r.updated_at.replace(' ', 'T')}Z` });
    }
  }

  const statuses = db
    .prepare(
      `SELECT local_date, source, nutrition_status FROM health_day_status
       WHERE user_id = ? AND local_date BETWEEN ? AND ? ORDER BY source = 'manual' ASC`
    )
    .all(userId, from, to);
  for (const r of statuses) {
    const day = days.get(r.local_date);
    if (day && !disabled(r.local_date, r.source)) day.nutrition = { status: r.nutrition_status, source: r.source };
  }
  return [...days.values()];
}

// ---- Schreiben ----

function upsertValue(db, userId, date, metric, source, value, observedAt) {
  db.prepare(
    `INSERT INTO health_daily_values (user_id, local_date, metric, source, value, unit, observed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, local_date, metric, source) DO UPDATE SET
       value = excluded.value, observed_at = excluded.observed_at, updated_at = datetime('now')`
  ).run(userId, date, metric, source, value, HEALTH_METRICS[metric].unit, observedAt);
}

function upsertStatus(db, userId, date, source, status, observedAt) {
  db.prepare(
    `INSERT INTO health_day_status (user_id, local_date, source, nutrition_status, observed_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, local_date, source) DO UPDATE SET
       nutrition_status = excluded.nutrition_status, observed_at = excluded.observed_at`
  ).run(userId, date, source, status, observedAt);
}

/** Manuelle Ernährung: null löscht den eigenen Wert (Import wird wieder sichtbar), Fehlendes bleibt. */
export function saveManualDay(db, userId, date, { values = {}, nutrition_status }) {
  const now = new Date(nowMs()).toISOString();
  db.transaction(() => {
    for (const [metric, value] of Object.entries(values)) {
      if (value === null) {
        db.prepare('DELETE FROM health_daily_values WHERE user_id = ? AND local_date = ? AND metric = ? AND source = ?').run(userId, date, metric, MANUAL);
      } else if (value !== undefined) upsertValue(db, userId, date, metric, MANUAL, value, now);
    }
    if (nutrition_status === null) {
      db.prepare('DELETE FROM health_day_status WHERE user_id = ? AND local_date = ? AND source = ?').run(userId, date, MANUAL);
    } else if (nutrition_status) upsertStatus(db, userId, date, MANUAL, nutrition_status, now);
  })();
  return readDays(db, userId, date, date)[0];
}

class ImportConflict extends Error {}

/**
 * Lieferung einer Verbindung übernehmen. Absolute Ersatzwerte je Tag und
 * Metrik: älterer Stand wird ignoriert, derselbe Stand mit anderem Wert ist ein
 * Widerspruch (409, nichts gespeichert).
 */
export function importDays(db, connection, body) {
  const allowed = new Set(JSON.parse(connection.metrics_json));
  const nutritionAllowed = NUTRITION_KEYS.some((k) => allowed.has(k));
  const denied = body.days.flatMap((day, i) => [
    ...Object.keys(day.values).filter((m) => !allowed.has(m)).map((m) => ['days', i, 'values', m]),
    ...(day.nutrition_status && day.nutrition_status !== 'unknown' && !nutritionAllowed ? [['days', i, 'nutrition_status']] : []),
  ]);
  if (denied.length) return { status: 403, body: { error: 'metric not allowed', details: denied.map((path) => ({ path })) } };

  const userId = connection.user_id;
  const observed = new Date(body.observed_at).toISOString();
  const counts = { accepted: 0, unchanged: 0, stale: 0 };
  const apply = (before, same, write) => {
    if (before && before.observed_at > observed) counts.stale += 1;
    else if (before && before.observed_at === observed && !same) throw new ImportConflict();
    else {
      write();
      counts[same ? 'unchanged' : 'accepted'] += 1;
    }
  };
  try {
    db.transaction(() => {
      for (const day of body.days) {
        for (const [metric, value] of Object.entries(day.values)) {
          const before = db
            .prepare('SELECT value, observed_at FROM health_daily_values WHERE user_id = ? AND local_date = ? AND metric = ? AND source = ?')
            .get(userId, day.local_date, metric, body.source);
          apply(before, before?.value === value, () => upsertValue(db, userId, day.local_date, metric, body.source, value, observed));
        }
        if (day.nutrition_status) {
          const before = db
            .prepare('SELECT nutrition_status, observed_at FROM health_day_status WHERE user_id = ? AND local_date = ? AND source = ?')
            .get(userId, day.local_date, body.source);
          apply(before, before?.nutrition_status === day.nutrition_status, () =>
            upsertStatus(db, userId, day.local_date, body.source, day.nutrition_status, observed)
          );
        }
      }
      db.prepare("UPDATE health_connections SET last_used_at = datetime('now') WHERE id = ?").run(connection.id);
    })();
  } catch (err) {
    if (!(err instanceof ImportConflict)) throw err;
    return { status: 409, body: { error: 'conflicting values for the same observed_at' } };
  }
  return { status: 200, body: counts };
}

/** Importierte Daten einer Quelle löschen — alles oder eingegrenzt auf Tag und Metrik. */
export function deleteImports(db, userId, source, { date = null, metric = null } = {}) {
  return db.transaction(() => {
    if (!metric) {
      db.prepare('DELETE FROM health_day_status WHERE user_id = ? AND source = ? AND (? IS NULL OR local_date = ?)').run(userId, source, date, date);
    }
    return db
      .prepare(
        `DELETE FROM health_daily_values WHERE user_id = ? AND source = ?
           AND (? IS NULL OR local_date = ?) AND (? IS NULL OR metric = ?)`
      )
      .run(userId, source, date, date, metric, metric).changes;
  })();
}

// ---- Verbindungen ----

const publicConnection = (row) => ({
  id: row.id,
  label: row.label,
  metrics: JSON.parse(row.metrics_json),
  created_at: row.created_at,
  expires_at: row.expires_at,
  revoked_at: row.revoked_at,
  last_used_at: row.last_used_at,
  active: !row.revoked_at && Date.parse(row.expires_at) > nowMs(),
});

export function listConnections(db, userId) {
  return db.prepare('SELECT * FROM health_connections WHERE user_id = ? ORDER BY id DESC').all(userId).map(publicConnection);
}

/** Der Zugang steht genau einmal in der Antwort; gespeichert wird nur sein Digest. */
export function createConnection(db, userId, { label, metrics, expires_days }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(nowMs() + expires_days * 86400000).toISOString();
  const { lastInsertRowid } = db
    .prepare('INSERT INTO health_connections (user_id, label, token_digest, metrics_json, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, label, hashToken(token), JSON.stringify([...new Set(metrics)]), expires);
  return { ...publicConnection(db.prepare('SELECT * FROM health_connections WHERE id = ?').get(lastInsertRowid)), token };
}

export function connectionForToken(db, token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM health_connections WHERE token_digest = ?').get(hashToken(token));
  return row && publicConnection(row).active ? row : null;
}

export function healthExport(db, userId) {
  return {
    values: db
      .prepare('SELECT local_date, metric, source, value, unit, quality, observed_at FROM health_daily_values WHERE user_id = ? ORDER BY local_date, metric, source')
      .all(userId),
    nutrition_status: db
      .prepare('SELECT local_date, source, nutrition_status, observed_at FROM health_day_status WHERE user_id = ? ORDER BY local_date, source')
      .all(userId),
    settings: settingsHistory(db, userId),
    connections: listConnections(db, userId),
  };
}
