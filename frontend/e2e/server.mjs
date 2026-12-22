import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Testserver: echter Build, echte API, frische Temp-Datenbank, stellbare Uhr.
// Nie gegen eine vorhandene Datenbank — der Pfad ist immer neu.
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lilief-e2e-')), 'e2e.db');
for (const key of ['GEMINI_API_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY']) delete process.env[key];

const backend = new URL('../../backend/', import.meta.url);
const load = (file) => import(new URL(file, backend));
const { getDb } = await load('src/db.js');
const { runMigrations } = await load('src/migrate.js');
const { createApp } = await load('src/app.js');
const { createUser } = await load('src/accounts.js');
const { default: express } = await import('express');

const db = getDb();
runMigrations(db);
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

const app = express();
app.use('/__e2e', express.json());
app.post('/__e2e/now', (req, res) => {
  process.env.TEST_NOW = req.body.now;
  res.json({ ok: true });
});
app.post('/__e2e/user', (req, res) => {
  const user = createUser(db, req.body);
  db.prepare("UPDATE users SET onboarded_at = datetime('now') WHERE id = ?").run(user.id);
  res.json(user);
});
app.post('/__e2e/befriend', (req, res) => {
  db.prepare("INSERT INTO friendships (requester_id, addressee_id, status) VALUES (?, ?, 'accepted')").run(req.body.a, req.body.b);
  res.json({ ok: true });
});
app.use((req, res, next) => (req.path.startsWith('/api') ? next() : express.static(dist)(req, res, next)));
app.use((req, res, next) => (req.path.startsWith('/api') ? next() : res.sendFile(path.join(dist, 'index.html'))));
app.use(createApp(db));
app.listen(4319);
