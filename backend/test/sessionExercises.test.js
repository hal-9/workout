import { describe, it, expect, beforeEach } from 'vitest';
import { setupTestApp } from './helpers.js';
import { activePlan, finishedSessions, NOT_LIGHT, sessionContents } from '../src/sessionExercises.js';

const bp = { id: 'bp', name: 'Bankdrücken', muscle: 'Brust', type: 'wt' };
const pushup = { id: 'a-pushup', name: 'Liegestütze', muscle: 'Brust', type: 'bw' };

describe('sessionExercises', () => {
  let db;
  let userId;
  let planId;

  function insertPlan(exercises, active = 1) {
    const plan = { schema_version: 1, name: 'Test', days: [{ key: 'push', name: 'Push', exercises }] };
    if (active) db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
    return db
      .prepare('INSERT INTO plans (user_id, name, schema_version, json_payload, active) VALUES (?, ?, 1, ?, ?)')
      .run(userId, plan.name, JSON.stringify(plan), active).lastInsertRowid;
  }

  function insertSession({ status = 'finished', finishedAt = '2026-11-01 10:00:00', adaptations = null, sets = [] }) {
    const id = db
      .prepare(
        'INSERT INTO sessions (user_id, plan_id, day_key, status, finished_at, adaptations_json) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(userId, planId, 'push', status, finishedAt, adaptations && JSON.stringify(adaptations)).lastInsertRowid;
    for (const [exerciseId, setNumber, reps] of sets) {
      db.prepare('INSERT INTO set_logs (session_id, exercise_id, set_number, reps) VALUES (?, ?, ?, ?)').run(
        id,
        exerciseId,
        setNumber,
        reps
      );
    }
    return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  }

  beforeEach(() => {
    ({ db } = setupTestApp());
    userId = db.prepare("SELECT id FROM users WHERE name = 'tuncay'").get().id;
    planId = insertPlan([bp]);
  });

  it('Session-Übungen = Plan-Snapshot + getauschte, Plan gewinnt bei gleicher Id', () => {
    const session = insertSession({
      adaptations: {
        replaced: [
          { original_id: 'bp', exercise: pushup },
          { original_id: 'bp', exercise: { ...bp, name: 'Fremd' } },
        ],
      },
    });
    insertPlan([{ ...bp, name: 'Neuer Plan' }]); // späterer Plan-Edit ändert den Snapshot nicht

    const { day, exercises } = sessionContents(db, session);
    expect(day.name).toBe('Push');
    expect([...exercises.keys()]).toEqual(['bp', 'a-pushup']);
    expect(exercises.get('bp').name).toBe('Bankdrücken');
    expect(exercises.get('a-pushup').name).toBe('Liegestütze');
  });

  it('beendete Sessions gruppiert pro Übung, älteste zuerst, ohne aktive/verworfene', () => {
    const late = insertSession({ finishedAt: '2026-11-02 10:00:00', sets: [['bp', 2, 8], ['bp', 1, 10], ['a-pushup', 1, 12]] });
    const early = insertSession({ finishedAt: '2026-11-01 10:00:00', sets: [['bp', 1, 5]] });
    insertSession({ status: 'active', finishedAt: null, sets: [['bp', 1, 99]] });
    insertSession({ status: 'discarded', sets: [['bp', 1, 99]] });
    insertSession({ finishedAt: '2026-11-03 10:00:00' }); // ohne Sätze

    const sessions = finishedSessions(db, userId);
    expect(sessions.map((s) => s.session_id)).toEqual([early.id, late.id]);
    expect(sessions[1].day_key).toBe('push');
    expect(sessions[1].setsByExercise.get('bp').map((s) => s.set_number)).toEqual([1, 2]);
    expect(sessions[1].setsByExercise.get('a-pushup')).toEqual([
      { set_number: 1, reps: 12, weight_kg: null, duration_s: null },
    ]);
  });

  it('NOT_LIGHT filtert leichte Versionen, ohne Filter zählen sie', () => {
    insertSession({ adaptations: { light: true } });
    const normal = insertSession({ adaptations: { light: false } });
    const plain = insertSession({});
    const ids = (where) =>
      db.prepare(`SELECT id FROM sessions WHERE user_id = ? ${where} ORDER BY id`).all(userId).map((r) => r.id);

    expect(ids('')).toHaveLength(3);
    expect(ids(`AND ${NOT_LIGHT}`)).toEqual([normal.id, plain.id]);
  });

  it('aktiver Plan: Zeile + geparster Plan, null ohne Plan', () => {
    const active = activePlan(db, userId);
    expect(active).toMatchObject({ id: planId, name: 'Test', schema_version: 1, plan: { name: 'Test' } });
    expect(active.created_at).toEqual(expect.any(String));

    db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
    expect(activePlan(db, userId)).toBeNull();
  });
});
