import { z } from 'zod';
import { isIsoDate } from 'shared';
import { EQUIPMENT_KEYS, EQUIPMENT_LABELS } from 'shared/muscles';
import { BUDGET_STEPS } from 'shared/sessionFit';

// Trainingsorte und Reisen (P5.3). Eine Reise betrifft nur ausgewählte offene
// Termine; der Plan bleibt unverändert und gilt danach von selbst wieder.

export const LOCATIONS = { home: 'Zuhause', gym: 'Studio', hotel: 'Hotel', none: 'Ohne Geräte' };
const DEFAULT_EQUIPMENT = {
  home: ['koerpergewicht'],
  gym: EQUIPMENT_KEYS,
  hotel: ['koerpergewicht'],
  none: ['koerpergewicht'],
};

const isoDate = z.string().refine(isIsoDate, 'Kein gültiges Datum');
export const locationSchema = z.object({ equipment: z.array(z.enum(EQUIPMENT_KEYS)).max(EQUIPMENT_KEYS.length) }).strict();
export const travelSchema = z
  .object({
    from_date: isoDate,
    to_date: isoDate,
    location: z.enum(Object.keys(LOCATIONS)),
    budget: z.number().refine((n) => BUDGET_STEPS.includes(n)).nullable().default(null),
    slots: z.array(z.object({ date: isoDate, day_key: z.string().min(1).max(100) }).strict()).min(1).max(60),
  })
  .strict()
  .refine((t) => t.from_date <= t.to_date, { path: ['to_date'], message: 'Ende liegt vor dem Anfang' });

export function listLocations(db, userId) {
  const own = new Map(db.prepare('SELECT kind, equipment_json FROM training_locations WHERE user_id = ?').all(userId).map((r) => [r.kind, JSON.parse(r.equipment_json)]));
  return Object.entries(LOCATIONS).map(([kind, label]) => ({
    kind,
    label,
    // Körpergewicht geht überall; „Ohne Geräte“ ist genau das.
    equipment: kind === 'none' ? ['koerpergewicht'] : [...new Set(['koerpergewicht', ...(own.get(kind) ?? DEFAULT_EQUIPMENT[kind])])],
    configured: own.has(kind) || kind === 'none',
  }));
}

export function saveLocation(db, userId, kind, equipment) {
  db.prepare(
    `INSERT INTO training_locations (user_id, kind, equipment_json) VALUES (?, ?, ?)
     ON CONFLICT (user_id, kind) DO UPDATE SET equipment_json = excluded.equipment_json`
  ).run(userId, kind, JSON.stringify(equipment));
  return listLocations(db, userId);
}

const periodsFor = (db, userId, group) =>
  db
    .prepare('SELECT * FROM travel_periods WHERE user_id = ? AND revision_group = ? ORDER BY from_date, id')
    .all(userId, group)
    .map((r) => ({ id: r.id, from_date: r.from_date, to_date: r.to_date, location: r.location, budget: r.budget, slots: JSON.parse(r.slots_json) }));

/**
 * Reisen an die Termine hängen: hinterlegte Alternative, wenn ihr Gerät am Ort
 * da ist, sonst wird die Lücke benannt. Pause hat Vorrang, Erledigtes bleibt.
 */
export function withTravel(db, userId, view, plan) {
  const periods = periodsFor(db, userId, view.revision_group);
  if (!periods.length) return { ...view, travel: [] };
  const equipment = new Map(listLocations(db, userId).map((l) => [l.kind, new Set(l.equipment)]));
  const alternatives = new Map(plan.alternatives.map((a) => [a.id, a]));
  const mark = (slot) => {
    if (slot.status !== 'open' && slot.status !== 'upcoming') return slot;
    const period = periods.find((p) => p.slots.some((s) => s.date === slot.date && s.day_key === slot.day_key));
    if (!period) return slot;
    const available = equipment.get(period.location);
    const chosen = [];
    const missing = [];
    for (const e of plan.days.find((d) => d.key === slot.day_key)?.exercises ?? []) {
      if (available.has(e.equipment)) continue;
      const alternative = alternatives.get(e.alternative);
      if (alternative && available.has(alternative.equipment)) chosen.push(e.id);
      else missing.push({ id: e.id, name: e.name, equipment: EQUIPMENT_LABELS[e.equipment] });
    }
    return {
      ...slot,
      travel: { id: period.id, location: period.location, label: LOCATIONS[period.location], budget: period.budget, alternatives: chosen, missing },
    };
  };
  return { ...view, travel: periods, slots: view.slots.map(mark), week_slots: view.week_slots.map(mark), next_slot: view.next_slot && mark(view.next_slot) };
}

export function createTravel(db, userId, input, view) {
  if (!view) return { status: 409, body: { error: 'no active plan' } };
  const issue = (message) => ({ status: 422, body: { error: 'validation failed', details: [{ code: 'custom', path: ['slots'], message }] } });
  const taken = new Set(periodsFor(db, userId, view.revision_group).flatMap((p) => p.slots.map((s) => `${s.date}|${s.day_key}`)));
  for (const s of input.slots) {
    const slot = view.slots.find((x) => x.date === s.date && x.day_key === s.day_key);
    if (!slot || s.date < input.from_date || s.date > input.to_date) return issue('Termin liegt nicht in Plan und Zeitraum');
    if (s.date < view.today || !['open', 'upcoming'].includes(slot.status)) {
      return issue(slot.status === 'paused' ? 'Der Termin ist pausiert — die Pause hat Vorrang' : 'Nur künftige offene Termine');
    }
    if (taken.has(`${s.date}|${s.day_key}`)) return { status: 409, body: { error: 'slot already travelling' } };
  }
  const { lastInsertRowid } = db
    .prepare('INSERT INTO travel_periods (user_id, revision_group, location, from_date, to_date, budget, slots_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, view.revision_group, input.location, input.from_date, input.to_date, input.budget, JSON.stringify(input.slots));
  return { status: 201, body: { id: Number(lastInsertRowid) } };
}

export function removeTravel(db, userId, id) {
  return db.prepare('DELETE FROM travel_periods WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
