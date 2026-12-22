import { describe, expect, it } from 'vitest';
import { buildHealthPayload } from '../scripts/healthPayload.js';
import { importSchema } from '../src/health.js';

const NOW = '2026-10-26T08:00:00Z'; // Montag nach der Zeitumstellung in Berlin
const build = (samples, extra = {}) =>
  buildHealthPayload({ samples, now: NOW, timezone: 'Europe/Berlin', nutritionSource: 'YAZIO', ...extra });
const day = (payload, date) => payload.days.find((d) => d.local_date === date)?.values;

describe('Vertrag Rohproben → Importpaket', () => {
  it('summiert Ernährung je lokalem Tag nur aus der eindeutigen Quelle', () => {
    const payload = build([
      { type: 'protein_g', start: '2026-10-25T22:30:00Z', value: 40, source: 'YAZIO' }, // 23:30 am 25.
      { type: 'protein_g', start: '2026-10-25T23:30:00Z', value: 30.2, source: 'YAZIO' }, // 00:30 am 26.
      { type: 'protein_g', start: '2026-10-26T06:00:00Z', value: 20.1, source: 'YAZIO' },
      { type: 'protein_g', start: '2026-10-26T06:00:00Z', value: 500, source: 'Andere App' },
    ]);
    expect(day(payload, '2026-10-25')).toEqual({ protein_g: 40 });
    expect(day(payload, '2026-10-26')).toEqual({ protein_g: 50.3 });
    expect(payload.days.every((d) => d.nutrition_status === 'unknown')).toBe(true);
  });

  it('ohne Quelle, ohne Aggregat, ohne Berechtigung: Wert fehlt statt 0', () => {
    expect(build([{ type: 'protein_g', start: NOW, value: 40, source: 'YAZIO' }], { nutritionSource: null })).toBeNull();
    expect(build([{ type: 'steps', start: NOW, value: 4000 }, { type: 'steps', start: NOW, value: 4100 }])).toBeNull();
    expect(build([])).toBeNull();
    expect(day(build([{ type: 'steps', start: NOW, value: 4100, aggregated: true }]), '2026-10-26')).toEqual({ steps: 4100 });
  });

  it('Schlaf: Überlappung einmal, ohne Bettzeit, zum Aufwachtag; Mittagsschlaf separat', () => {
    const payload = build([
      { type: 'sleep', stage: 'inBed', start: '2026-10-25T20:00:00Z', end: '2026-10-26T06:00:00Z' },
      { type: 'sleep', stage: 'core', start: '2026-10-25T21:00:00Z', end: '2026-10-25T22:00:00Z' },
      { type: 'sleep', stage: 'asleep', start: '2026-10-25T21:00:00Z', end: '2026-10-26T04:00:00Z' },
      { type: 'sleep', stage: 'awake', start: '2026-10-26T04:00:00Z', end: '2026-10-26T04:30:00Z' },
      { type: 'sleep', stage: 'rem', start: '2026-10-26T04:30:00Z', end: '2026-10-26T05:00:00Z' },
      { type: 'sleep', stage: 'asleep', start: '2026-10-25T12:00:00Z', end: '2026-10-25T12:20:00Z' },
    ]);
    expect(day(payload, '2026-10-26')).toEqual({ sleep_min: 450 });
    expect(day(payload, '2026-10-25')).toEqual({ sleep_min: 20 });
  });

  it('letztes Gewicht des Tages, höchstens vier Tage, nur gewählte Werte, vom Server-Schema akzeptiert', () => {
    process.env.TEST_NOW = NOW;
    const payload = build(
      [
        { type: 'weight_kg', start: '2026-10-26T07:00:00Z', value: 96.4 },
        { type: 'weight_kg', start: '2026-10-26T05:00:00Z', value: 97 },
        { type: 'weight_kg', start: '2026-10-22T07:00:00Z', value: 98 },
        { type: 'steps', start: NOW, value: 100, aggregated: true },
      ],
      { metrics: ['weight_kg'] }
    );
    expect(payload.days).toEqual([{ local_date: '2026-10-26', nutrition_status: 'unknown', values: { weight_kg: 96.4 } }]);
    expect(importSchema.safeParse(payload).success).toBe(true);
    // So formatiert iOS „ISO 8601“: mit Zeitversatz statt Z.
    expect(importSchema.safeParse({ ...payload, observed_at: '2026-10-26T09:00:00+01:00' }).success).toBe(true);
    delete process.env.TEST_NOW;
  });
});
