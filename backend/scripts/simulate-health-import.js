// Spielt den iPhone-Kurzbefehl mit erfundenen Werten durch. Nur gegen localhost.
//   HEALTH_IMPORT_TOKEN=… npm run simulate:health -w backend [-- --protein 164] [--dry-run]
import { parseArgs } from 'node:util';
import { buildHealthPayload } from './healthPayload.js';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    protein: { type: 'string', default: '158' },
    'dry-run': { type: 'boolean', default: false },
  },
});
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const protein = Number(args.protein);
if (!Number.isFinite(protein) || protein < 0) fail('--protein braucht eine Zahl ab 0.');

const now = Date.now();
const timezone = 'Europe/Berlin';
const ago = (hours) => new Date(now - hours * 3600 * 1000).toISOString();
const payload = buildHealthPayload({
  now,
  timezone,
  nutritionSource: 'YAZIO',
  samples: [
    { type: 'protein_g', start: ago(0.02), value: protein, source: 'YAZIO' },
    { type: 'energy_kcal', start: ago(0.02), value: 1340, source: 'YAZIO' },
    { type: 'protein_g', start: ago(0.01), value: 999, source: 'Andere App' }, // muss herausfallen
    { type: 'steps', start: ago(0.02), value: 7840, aggregated: true },
    { type: 'weight_kg', start: ago(0.03), value: 96.4 },
    { type: 'sleep', stage: 'core', start: ago(9), end: ago(3) },
    { type: 'sleep', stage: 'asleep', start: ago(9), end: ago(2) }, // überlappt: zählt nicht doppelt
  ],
});
console.log(JSON.stringify(payload, null, 2));
if (args['dry-run']) process.exit(0);

const url = new URL('/api/health/import', args.url);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail('Der Simulator sendet nur an localhost.');
const bearer = process.env.HEALTH_IMPORT_TOKEN;
if (!bearer) fail('HEALTH_IMPORT_TOKEN fehlt (Menü → Gesundheit und KI → Verbindung hinzufügen).');

const res = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
  body: JSON.stringify(payload),
}).catch((err) => fail(`Nicht erreichbar: ${err.cause?.code ?? err.message}`));
console.log(res.status, await res.text());
if (!res.ok) process.exit(1);
