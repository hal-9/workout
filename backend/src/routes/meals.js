import { Router } from 'express';
import { z } from 'zod';
import { DIETS, suggestMeals } from 'shared/meals';
import { requireAuth } from '../auth.js';
import { goalOn, listGoals } from '../goals.js';
import { readDays } from '../health.js';
import { todayLocal } from '../planSchedule.js';

// Eigene Mahlzeiten (P4.3). Ein Vorschlag trägt nichts ein — weder hier noch in YAZIO.
const item = z.string().trim().min(1).max(60);
const mealSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    portion: z.string().trim().max(120).default(''),
    kcal: z.number().min(0).max(5000).nullable().default(null),
    protein_g: z.number().min(0).max(300).nullable().default(null),
    prep_minutes: z.number().int().min(0).max(600).nullable().default(null),
    diet: z.enum(DIETS).nullable().default(null),
    tags: z.array(item).max(20).default([]),
    contains: z.array(item).max(60).nullable().default(null),
    free_from: z.array(item).max(60).default([]),
  })
  .strict();
const preferenceSchema = z.object({ diet: z.enum(DIETS).nullable(), excluded: z.array(item).max(60) }).strict();

const toMeal = (r) => ({
  id: r.id,
  name: r.name,
  portion: r.portion,
  kcal: r.kcal,
  protein_g: r.protein_g,
  prep_minutes: r.prep_minutes,
  diet: r.diet,
  tags: JSON.parse(r.tags_json),
  contains: r.contains_json ? JSON.parse(r.contains_json) : null,
  free_from: JSON.parse(r.free_from_json),
});

export const listMeals = (db, userId) =>
  db.prepare('SELECT * FROM meal_favorites WHERE user_id = ? ORDER BY name COLLATE NOCASE, id').all(userId).map(toMeal);

export function mealPreferences(db, userId) {
  const row = db.prepare('SELECT diet, excluded_json FROM meal_preferences WHERE user_id = ?').get(userId);
  return { diet: row?.diet ?? null, excluded: row ? JSON.parse(row.excluded_json) : [] };
}

export function mealsRouter(db) {
  const router = Router();
  router.use(requireAuth(db));
  const invalid = (res, error) => res.status(422).json({ error: 'validation failed', details: error.issues });
  const values = (m) => [
    m.name, m.portion, m.kcal, m.protein_g, m.prep_minutes, m.diet,
    JSON.stringify(m.tags), m.contains ? JSON.stringify(m.contains) : null, JSON.stringify(m.free_from),
  ];

  router.get('/meal-favorites', (req, res) => {
    res.json({ meals: listMeals(db, req.user.id), preferences: mealPreferences(db, req.user.id) });
  });

  router.post('/meal-favorites', (req, res) => {
    const parsed = mealSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO meal_favorites (name, portion, kcal, protein_g, prep_minutes, diet, tags_json, contains_json, free_from_json, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(...values(parsed.data), req.user.id);
    res.status(201).json({ meal: { id: Number(lastInsertRowid), ...parsed.data } });
  });

  router.put('/meal-favorites/:id', (req, res) => {
    const parsed = mealSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    const { changes } = db
      .prepare(
        `UPDATE meal_favorites SET name = ?, portion = ?, kcal = ?, protein_g = ?, prep_minutes = ?, diet = ?, tags_json = ?,
           contains_json = ?, free_from_json = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`
      )
      .run(...values(parsed.data), Number(req.params.id), req.user.id);
    if (!changes) return res.status(404).json({ error: 'not found' });
    res.json({ meal: { id: Number(req.params.id), ...parsed.data } });
  });

  router.delete('/meal-favorites/:id', (req, res) => {
    const { changes } = db.prepare('DELETE FROM meal_favorites WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
    if (!changes) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  });

  router.put('/meal-preferences', (req, res) => {
    const parsed = preferenceSchema.safeParse(req.body ?? {});
    if (!parsed.success) return invalid(res, parsed.error);
    db.prepare(
      `INSERT INTO meal_preferences (user_id, diet, excluded_json) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET diet = excluded.diet, excluded_json = excluded.excluded_json`
    ).run(req.user.id, parsed.data.diet, JSON.stringify(parsed.data.excluded));
    res.json(mealPreferences(db, req.user.id));
  });

  router.get('/meal-suggestions', (req, res) => {
    const minutes = z.coerce.number().int().min(1).max(600).optional().safeParse(req.query.minutes);
    if (!minutes.success) return invalid(res, minutes.error);
    const today = todayLocal();
    const [day] = readDays(db, req.user.id, today, today);
    const goals = listGoals(db, req.user.id);
    const protein = goalOn(goals, 'protein_g', today);
    const energy = goalOn(goals, 'energy_kcal', today);
    const left = (goal, bound, metric) =>
      goal?.[bound] != null && day.metrics[metric] ? Math.max(0, goal[bound] - day.metrics[metric].value) : null;
    const context = {
      protein_left: left(protein, 'target_min', 'protein_g'),
      energy_left: left(energy, 'target_max', 'energy_kcal'),
      max_minutes: minutes.data ?? null,
      // Rangfolge nur mit Werten von heute und eigenem Ziel, sonst schlicht die Favoriten.
      fresh: Boolean(day.metrics.protein_g && protein?.target_min != null),
    };
    res.json({ context, ...suggestMeals(listMeals(db, req.user.id), mealPreferences(db, req.user.id), context) });
  });

  return router;
}
