import { describe, it, expect } from 'vitest';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getDb, resetDb } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

describe('migration runner', () => {
  it('is idempotent across repeated runs', () => {
    process.env.DATABASE_PATH = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'workout-migrate-')),
      'test.db'
    );
    resetDb();
    const db = getDb();

    runMigrations(db);
    runMigrations(db);

    const expected = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).length;
    const count = db
      .prepare('SELECT COUNT(*) AS c FROM schema_migrations')
      .get().c;
    expect(count).toBe(expected);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
      .all();
    expect(tables).toHaveLength(1);

    const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
    expect(sessionColumns).toContain('note');
    const rpeTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='exercise_rpe'")
      .all();
    expect(rpeTable).toHaveLength(1);
  });

  it('hebt eine v1/v2-Bestandsdatenbank an, ohne alte Zeilen zu ändern, auch beim zweiten Start', async () => {
    resetDb();
    process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'workout-upgrade-')), 'test.db');
    const db = getDb();
    // Stand vor der Roadmap: genau 001–015.
    db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql') && f < '016').sort()) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(file);
    }
    const v2 = JSON.parse(fs.readFileSync(path.join(migrationsDir, '../test/fixtures/foundation.v2.json'), 'utf8'));
    const v1 = {
      schema_version: 1, name: 'Alt',
      days: [{ key: 'a', name: 'A', focus: '', exercises: [{ id: 'pu', name: 'Liegestütze', muscle: 'Brust', type: 'bw', sets: 2, target_reps: '8-12', target_seconds: null, default_weight_kg: null, cue: '', video_query: '' }] }],
    };
    const digest = bcrypt.hashSync('platzhalter1', 4);
    const addUser = db.prepare("INSERT INTO users (id, name, email, password_digest, onboarded_at) VALUES (?, ?, ?, ?, datetime('now'))");
    addUser.run(1, 'alt', 'alt@example.com', digest);
    addUser.run(2, 'neu', 'neu@example.com', digest);
    const addPlan = db.prepare('INSERT INTO plans (id, user_id, name, schema_version, json_payload, active) VALUES (?, ?, ?, ?, ?, 1)');
    addPlan.run(1, 1, 'Alt', 1, JSON.stringify(v1));
    addPlan.run(2, 2, v2.name, 2, JSON.stringify(v2));
    db.prepare("INSERT INTO plan_schedules (plan_id, user_id, start_date, timezone, weeks, state, revision_group) VALUES (2, 2, '2026-12-28', 'Europe/Berlin', 12, 'active', 2)").run();
    db.exec(`
      INSERT INTO sessions (id, user_id, plan_id, day_key, status, finished_at) VALUES (1, 1, 1, 'a', 'finished', datetime('now'));
      INSERT INTO sessions (id, user_id, plan_id, day_key, status) VALUES (2, 1, 1, 'a', 'active');
      INSERT INTO set_logs (session_id, exercise_id, set_number, reps) VALUES (1, 'pu', 1, 9), (2, 'pu', 1, 10);
      INSERT INTO max_tests (user_id, kind, value, date) VALUES (2, 'bodyweight', 96.5, '2026-12-28');
      INSERT INTO measurements (user_id, local_date, waist_cm) VALUES (2, '2026-12-28', 101);
    `);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'schema_migrations'").all().map((t) => t.name);
    const dump = () => JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
    const before = dump();

    runMigrations(db);
    expect(dump()).toBe(before);
    runMigrations(db);
    expect(dump()).toBe(before);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

    // Alte Konten arbeiten weiter: laufendes v1-Workout abschließen, v2-Plan lesen.
    const app = createApp(db);
    const old = request.agent(app);
    await old.post('/api/login').send({ email: 'alt@example.com', password: 'platzhalter1' }).expect(200);
    expect((await old.get('/api/sessions/recent').expect(200)).body.active.session_id).toBe(2);
    await old.post('/api/sessions/2/finish').send({}).expect(200);
    const next = request.agent(app);
    await next.post('/api/login').send({ email: 'neu@example.com', password: 'platzhalter1' }).expect(200);
    expect((await next.get('/api/plan').set('X-Plan-Schema', '2').expect(200)).body.schema_version).toBe(2);
    const { body } = await next.get('/api/health/days?from=2026-12-28&to=2026-12-28').expect(200);
    expect(body.days[0].metrics).toMatchObject({ weight_kg: { value: 96.5 }, waist_cm: { value: 101 } });
  });
});
