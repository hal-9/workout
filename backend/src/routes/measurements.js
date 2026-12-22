import { Router } from 'express';
import { z } from 'zod';
import { isIsoDate } from 'shared';
import { requireAuth } from '../auth.js';

// Freiwilliges Messprotokoll je Nutzer und lokalem Datum. null = unbekannt, 0 ist ein Messwert.
const num = (max) => z.number().min(0).max(max).nullable().optional();
const positive = (max) => z.number().positive().max(max).nullable().optional();
const int = (max) => z.number().int().min(0).max(max).nullable().optional();
export const measurementSchema = z
  .object({
    weight_kg: positive(400),
    waist_cm: positive(300),
    pushups: int(1000),
    pullups: int(500),
    hang_s: int(3600),
    squats: int(2000),
    longest_run_min: num(1440),
    vo2max: num(100),
    steps: int(200000),
    recovery: z.number().int().min(1).max(10).nullable().optional(),
  })
  .strict();
const FIELDS = Object.keys(measurementSchema.shape);

// Altbestand aus der Zeit vor der strengeren Prüfung: bleibt gespeichert, wird
// markiert und zählt in keinem Trend mit.
function withFlags(row) {
  const bad = ['weight_kg', 'waist_cm'].filter((f) => row[f] != null && row[f] <= 0);
  if (!isIsoDate(row.local_date)) bad.unshift('local_date');
  return bad.length ? { ...row, invalid: bad } : row;
}

export function measurementsRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/measurements', (req, res) => {
    const rows = db
      .prepare(`SELECT local_date, ${FIELDS.join(', ')} FROM measurements WHERE user_id = ? ORDER BY local_date DESC LIMIT 400`)
      .all(req.user.id);
    res.json({ measurements: rows.map(withFlags) });
  });

  // Upsert eines Tages. Nicht gesendete Felder bleiben, explizites null löscht den Wert.
  router.put('/measurements/:date', (req, res) => {
    if (!isIsoDate(req.params.date)) return res.status(422).json({ error: 'invalid date' });
    const parsed = measurementSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    }
    const sent = FIELDS.filter((f) => f in parsed.data);
    const tx = db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO measurements (user_id, local_date) VALUES (?, ?)').run(req.user.id, req.params.date);
      if (sent.length) {
        db.prepare(
          `UPDATE measurements SET ${sent.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now')
           WHERE user_id = ? AND local_date = ?`
        ).run(...sent.map((f) => parsed.data[f]), req.user.id, req.params.date);
      }
      const row = db.prepare(`SELECT local_date, ${FIELDS.join(', ')} FROM measurements WHERE user_id = ? AND local_date = ?`).get(req.user.id, req.params.date);
      if (FIELDS.every((f) => row[f] === null)) {
        db.prepare('DELETE FROM measurements WHERE user_id = ? AND local_date = ?').run(req.user.id, req.params.date);
        return null;
      }
      return row;
    });
    const row = tx();
    res.json({ measurement: row });
  });

  return router;
}
