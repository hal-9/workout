import { describe, expect, it } from 'vitest';
import { planJourney, weightSinceStart } from './planJourney.js';

const day = (local_date, kg) => ({ local_date, metrics: kg == null ? {} : { weight_kg: { value: kg } } });
const start = '2027-01-04';

describe('planJourney', () => {
  it('zählt erledigte Termine, pausierte fallen aus dem Soll', () => {
    const slots = ['done', 'done', 'missed', 'paused', 'open', 'active', 'upcoming'].map((status) => ({ status }));
    expect(planJourney(slots)).toEqual({ done: 2, total: 6, percent: 33 });
    expect(planJourney([{ status: 'paused' }])).toEqual({ done: 0, total: 0, percent: 0 });
  });
});

describe('weightSinceStart', () => {
  it('vergleicht mit der letzten Messung bis zum Start', () => {
    const base = [day('2026-12-30', 101), day('2027-01-03', 100), day('2027-01-05', 99.5)];
    expect(weightSinceStart(base, [day('2027-02-01', 98.4), day('2027-02-02')], start)).toMatchObject({
      date: '2027-02-01', kg: 98.4, baseline: { date: '2027-01-03', kg: 100 }, change: -1.6,
    });
  });

  it('nimmt sonst die erste Messung danach; eine einzelne Messung hat keine Veränderung', () => {
    const days = [day('2027-01-06', 100), day('2027-01-08', 100.5)];
    expect(weightSinceStart(days, days, start).change).toBe(0.5);
    expect(weightSinceStart([days[0]], [days[0]], start).change).toBeNull();
  });

  it('ohne aktuelle Messung kein Gewicht', () => {
    expect(weightSinceStart([day('2027-01-03', 100)], [day('2027-03-01')], start)).toBeNull();
    expect(weightSinceStart(undefined, undefined, start)).toBeNull();
  });
});
