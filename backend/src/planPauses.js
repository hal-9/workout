import { z } from 'zod';
import { addDays, isIsoDate, scheduleAt } from 'shared';
import { todayLocal } from './planSchedule.js';

// Pausen eines v2-Plans. Der Plan verschiebt sich nicht: offene Termine im
// Zeitraum fallen aus Soll und Streak, erledigte und laufende bleiben stehen.

const isoDate = z.string().refine(isIsoDate, 'Kein gültiges Datum');

export const pauseSchema = z
  .object({
    from_date: isoDate,
    to_date: isoDate,
    reason: z.string().trim().max(200).nullable().optional(),
    preview: z.boolean().optional(),
  })
  .strict()
  .refine((p) => p.from_date <= p.to_date, { path: ['to_date'], message: 'Ende liegt vor dem Anfang' });

export function pausesFor(db, userId, revisionGroup) {
  return db
    .prepare(
      `SELECT id, from_date, to_date, reason FROM plan_pauses
       WHERE user_id = ? AND revision_group = ? ORDER BY from_date ASC`
    )
    .all(userId, revisionGroup);
}

export function createPause(db, userId, { from_date, to_date, reason, preview }, loadView) {
  const view = loadView();
  if (!view) return { status: 409, body: { error: 'no active plan' } };
  if (to_date < view.start_date || from_date > view.end_date) {
    return {
      status: 422,
      body: { error: 'validation failed', details: [{ code: 'custom', path: ['from_date'], message: 'Liegt außerhalb des Plans' }] },
    };
  }
  const overlap = view.pauses.find((p) => p.from_date <= to_date && from_date <= p.to_date);
  if (overlap) return { status: 409, body: { error: 'pause overlaps', pause: overlap } };

  const inRange = view.slots.filter((s) => s.date >= from_date && s.date <= to_date);
  const after = scheduleAt({ ...view, pauses: [...view.pauses, { from_date, to_date }] }, view.today);
  const effect = {
    affected: inRange.filter((s) => s.status !== 'done' && s.status !== 'active'),
    protected: inRange.filter((s) => s.status === 'done' || s.status === 'active'),
    next_slot: after.next_slot,
    end_date: view.end_date,
  };
  if (preview) return { status: 200, body: { preview: true, ...effect } };

  const id = Number(
    db
      .prepare('INSERT INTO plan_pauses (user_id, revision_group, from_date, to_date, reason) VALUES (?, ?, ?, ?, ?)')
      .run(userId, view.revision_group, from_date, to_date, reason || null).lastInsertRowid
  );
  return { status: 201, body: { id, ...effect } };
}

export function removePause(db, userId, id, endEarly) {
  const pause = db.prepare('SELECT * FROM plan_pauses WHERE id = ? AND user_id = ?').get(id, userId);
  if (!pause) return { status: 404, body: { error: 'not found' } };
  const zone = db.prepare('SELECT timezone FROM plan_schedules WHERE revision_group = ?').get(pause.revision_group)?.timezone;
  const today = todayLocal(zone);
  if (endEarly && pause.from_date < today) {
    if (pause.to_date >= today) db.prepare('UPDATE plan_pauses SET to_date = ? WHERE id = ?').run(addDays(today, -1), id);
    return { status: 200, body: { ok: true, ended: true } };
  }
  db.prepare('DELETE FROM plan_pauses WHERE id = ?').run(id);
  return { status: 200, body: { ok: true } };
}
