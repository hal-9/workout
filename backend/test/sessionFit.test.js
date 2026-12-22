import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { resolveSession } from 'shared';
import { applyBudget, estimateMinutes, exerciseSeconds, fitSession } from 'shared/sessionFit';

const plan = JSON.parse(fs.readFileSync(new URL('./fixtures/foundation.v2.json', import.meta.url), 'utf8'));
const DAYS = { kraft: '2027-01-11', ausdauer: '2027-01-12', ruecken: '2027-01-14', athletik: '2027-01-16' };
const snap = (dayKey, mode = 'normal') => resolveSession(plan, { scheduledDate: DAYS[dayKey], dayKey, mode });
const ids = (fit) => fit.exercises.map((e) => e.id);

describe('Restzeit', () => {
  it('keine Pause nach dem letzten Satz, Pause bei einseitigen Übungen nur je Satzpaar', () => {
    const e = { type: 'time', target_seconds: 30, sets: 3, rest_seconds: 60 };
    expect(exerciseSeconds(e)).toBe(3 * 30 + 2 * 60);
    expect(exerciseSeconds({ ...e, unilateral: true })).toBe(6 * 30 + 2 * 60);
    expect(exerciseSeconds(e, 2)).toBe(30);
    expect(exerciseSeconds(e, 3)).toBe(0);
  });

  it('Planbereich ohne Historie, Median mit Historie, Quelle ist benannt', () => {
    const { exercises, day } = snap('kraft');
    expect(estimateMinutes({ full: exercises, minutes: day.minutes })).toEqual({ min: 70, max: 80, source: 'plan' });
    expect(estimateMinutes({ full: exercises, minutes: day.minutes, median: 60 })).toMatchObject({ min: 54, max: 66, source: 'history' });
    expect(estimateMinutes({ full: exercises }).source).toBe('estimate');
    const done = Object.fromEntries(exercises.map((e) => [e.id, 99]));
    expect(estimateMinutes({ full: exercises, completed: done, minutes: day.minutes })).toMatchObject({ min: 0, max: 0 });
  });
});

describe('fitSession', () => {
  for (const dayKey of Object.keys(DAYS)) {
    for (const budget of [20, 30, 45, 60, null]) {
      it(`${dayKey} mit ${budget ?? 'Original'}: deterministisch, ehrlich, Reihenfolge stabil`, () => {
        const s = snap(dayKey);
        const fit = fitSession(s, budget);
        expect(fitSession(s, budget)).toEqual(fit);
        expect(s).toEqual(snap(dayKey)); // Eingabe unberührt
        expect(ids(fit)).toEqual(s.exercises.map((e) => e.id).filter((id) => ids(fit).includes(id)));
        if (fit.fits && budget) expect(fit.estimate.max).toBeLessThanOrEqual(budget);
        if (!fit.fits) expect(fit.min_minutes).toBeGreaterThan(budget);
        if (budget == null) expect(fit.removed).toEqual([]);
        expect(fit.exercises.some((e) => e.phase === 'warmup')).toBe(true);
        // Vorgeschriebene Pausen bleiben, nur Sätze ändern sich.
        for (const e of fit.exercises) {
          expect({ ...e, sets: 0 }).toEqual({ ...s.exercises.find((x) => x.id === e.id), sets: 0 });
        }
      });
    }
  }

  it('erst C, dann B, dann Sätze; A bleibt', () => {
    const fit = fitSession(snap('kraft'), 45);
    expect(fit.removed.map((r) => r.priority)).toEqual(['C', 'C', 'B']);
    expect(fit.reduced.every((r) => r.to >= 2)).toBe(true);
    expect(ids(fit)).toContain('goblet');
  });

  it('eigene Prioritäten gewinnen, auch für Carry', () => {
    const fit = fitSession(snap('kraft'), 60, {}, { tragen: 'C', 'dead-bug': 'C' });
    expect(fit.removed.map((r) => r.exercise_id)).toContain('tragen');
    expect(ids(fit)).toContain('goblet');
  });

  it('mitten im Training: Begonnenes und laufende Intervalle bleiben, keine Reduktion unter Geloggtes', () => {
    const s = snap('kraft');
    const fit = fitSession(s, 20, { 'gehen-a': 1, 'liegestuetz-a': 3, rudern: 5, 'brustdehnung-a': 1 });
    expect(ids(fit)).toEqual(expect.arrayContaining(['brustdehnung-a', 'rudern', 'liegestuetz-a']));
    expect(fit.exercises.find((e) => e.id === 'rudern').sets).toBe(3); // 5 Zeilen = dritter Satz begonnen
    expect(fit.exercises.find((e) => e.id === 'liegestuetz-a').sets).toBe(3);
    const sat = fitSession(snap('athletik'), 30, { intervalle: 1 });
    expect(ids(sat)).toContain('intervalle');
    expect(ids(fitSession(snap('athletik'), 60))).not.toContain('intervalle');
  });

  it('Lauftag: das Intervall ist die Hauptsache', () => {
    expect(ids(fitSession(snap('ausdauer'), 45))).toContain('laufen');
  });

  it('leicht: kein zweiter Satzabzug', () => {
    expect(fitSession(snap('kraft', 'light'), 20).reduced).toEqual([]);
  });

  it('applyBudget wendet die gespeicherte Kürzung an', () => {
    const s = snap('kraft');
    const out = applyBudget(s.exercises, { removed: ['tragen'], sets: { bank: 2 } });
    expect(out.map((e) => e.id)).not.toContain('tragen');
    expect(out.find((e) => e.id === 'bank').sets).toBe(2);
    expect(s.exercises.find((e) => e.id === 'bank').sets).toBe(3);
  });
});
