import { Router } from 'express';
import { z } from 'zod';
import { LIBRARY } from 'shared/library';
import { requireAuth } from '../auth.js';
import { activePlan } from '../sessionExercises.js';

// Private Notizen und Geräteeinstellungen je Übung. Klartext, nur für den
// Besitzer — nie in Prompts, Push, Freunde- oder Partner-Ansichten.
export const LOCATION_KINDS = ['home', 'gym', 'hotel', 'none'];
const location = z.enum(['', ...LOCATION_KINDS]).default('');
const noteSchema = z
  .object({
    note: z.string().trim().min(1).max(1000),
    location,
    // Plan, in dem die Notiz entstand (offline geschrieben, später gesendet).
    revision_group: z.number().int().positive().nullable().optional(),
  })
  .strict();

const libraryIds = new Set(LIBRARY.map((e) => e.id));

export function exerciseNotesRouter(db) {
  const router = Router();
  router.use(requireAuth(db));

  // Bibliotheks-Ids gelten überall. Planspezifische Ids sind nur im eigenen Plan
  // eindeutig; revision_group hält sie über Bearbeitungen hinweg stabil.
  function planScope(userId, revisionGroup) {
    if (revisionGroup != null) {
      const own = db.prepare('SELECT 1 FROM plan_schedules WHERE user_id = ? AND revision_group = ?').get(userId, revisionGroup);
      return own ? `plan:${revisionGroup}` : null;
    }
    const group = activePlan(db, userId)?.schedule?.revision_group;
    return group ? `plan:${group}` : 'plan:v1';
  }
  const scopeFor = (userId, exerciseId, revisionGroup) =>
    libraryIds.has(exerciseId) ? 'library' : planScope(userId, revisionGroup);

  const COLUMNS = 'exercise_id, location, note, updated_at';

  router.get('/exercise-notes', (req, res) => {
    const notes = db
      .prepare(`SELECT ${COLUMNS} FROM exercise_notes WHERE user_id = ? AND scope IN ('library', ?) ORDER BY exercise_id, location`)
      .all(req.user.id, planScope(req.user.id));
    res.json({ notes });
  });

  router.get('/exercise-notes/:exerciseId', (req, res) => {
    const id = req.params.exerciseId;
    const notes = db
      .prepare(`SELECT ${COLUMNS} FROM exercise_notes WHERE user_id = ? AND scope = ? AND exercise_id = ? ORDER BY location`)
      .all(req.user.id, scopeFor(req.user.id, id), id);
    res.json({ notes });
  });

  router.put('/exercise-notes/:exerciseId', (req, res) => {
    const id = req.params.exerciseId;
    const parsed = noteSchema.safeParse(req.body ?? {});
    if (!parsed.success || id.length > 100) {
      return res.status(422).json({ error: 'validation failed', details: parsed.error?.issues ?? [] });
    }
    const scope = scopeFor(req.user.id, id, parsed.data.revision_group);
    if (!scope) return res.status(404).json({ error: 'plan not found' });
    db.prepare(
      `INSERT INTO exercise_notes (user_id, scope, exercise_id, location, note) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, scope, exercise_id, location) DO UPDATE SET note = excluded.note, updated_at = datetime('now')`
    ).run(req.user.id, scope, id, parsed.data.location, parsed.data.note);
    res.json({ note: { exercise_id: id, location: parsed.data.location, note: parsed.data.note } });
  });

  router.delete('/exercise-notes/:exerciseId', (req, res) => {
    const parsed = z.object({ location, revision_group: z.coerce.number().int().positive().optional() }).safeParse(req.query);
    if (!parsed.success) return res.status(422).json({ error: 'validation failed', details: parsed.error.issues });
    const id = req.params.exerciseId;
    const scope = scopeFor(req.user.id, id, parsed.data.revision_group);
    db.prepare('DELETE FROM exercise_notes WHERE user_id = ? AND scope = ? AND exercise_id = ? AND location = ?').run(
      req.user.id,
      scope,
      id,
      parsed.data.location
    );
    res.json({ ok: true });
  });

  return router;
}
