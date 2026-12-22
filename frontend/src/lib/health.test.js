import { describe, expect, it } from 'vitest';
import { formatMetric, parseNumber } from './health.js';

describe('Tageswerte anzeigen', () => {
  it('unterscheidet fehlend und echte Null', () => {
    expect(formatMetric('steps', null)).toBe('Keine Daten');
    expect(formatMetric('steps', 0)).toBe('0');
    expect(formatMetric('sleep_min', 423)).toBe('7:03 h');
    expect(formatMetric('weight_kg', 95.8)).toBe('95,8 kg');
    expect(formatMetric('energy_kcal', 2340)).toBe('2.340 kcal');
  });
  it('liest deutsche Zahlen', () => {
    expect(parseNumber('95,8')).toBe(95.8);
    expect(parseNumber(' ')).toBeNull();
    expect(parseNumber('abc')).toBeUndefined();
  });
});
