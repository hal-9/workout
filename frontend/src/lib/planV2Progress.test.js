import { describe, it, expect } from 'vitest';
import {
  DEFAULT_STEP_GOALS,
  MEASUREMENT_FIELDS,
  formatStepGoal,
  isCheckpointWeek,
  latestValues,
  measurementPatch,
  nextCheckpoint,
  parseMeasurementValue,
  stepGoalForWeek,
  weightMean7,
} from './planV2Progress.js';
import { formatProposalChange, proposalHeadline, proposalEffect } from './progressionView.js';

const field = (key) => MEASUREMENT_FIELDS.find((f) => f.key === key);

describe('stepGoalForWeek', () => {
  it('je zwei Wochen 6500/7000/7500/8000, danach 8000–10000', () => {
    const weeks = Array.from({ length: 10 }, (_, i) => stepGoalForWeek(DEFAULT_STEP_GOALS, i + 1).min);
    expect(weeks).toEqual([6500, 6500, 7000, 7000, 7500, 7500, 8000, 8000, 8000, 8000]);
    expect(formatStepGoal(stepGoalForWeek(DEFAULT_STEP_GOALS, 9))).toBe('8.000–10.000');
    expect(formatStepGoal(stepGoalForWeek(DEFAULT_STEP_GOALS, 1))).toBe('6.500');
  });
  it('aus, ohne Woche oder ohne Anschlussbereich: null', () => {
    expect(stepGoalForWeek(null, 3)).toBe(null);
    expect(stepGoalForWeek({ steps: null }, 3)).toBe(null);
    expect(stepGoalForWeek(DEFAULT_STEP_GOALS, null)).toBe(null);
    expect(stepGoalForWeek({ steps: { weekly: [5000], after: null } }, 2)).toBe(null);
  });
});

describe('Checkpoints', () => {
  const cps = [
    { week: 4, date: '2027-01-24' },
    { week: 8, date: '2027-02-21' },
    { week: 12, date: '2027-03-21' },
  ];
  it('nächster Checkpoint inklusive heute', () => {
    expect(nextCheckpoint(cps, '2027-01-24').week).toBe(4);
    expect(nextCheckpoint(cps, '2027-01-25').week).toBe(8);
    expect(nextCheckpoint(cps, '2027-03-22')).toBe(null);
  });
  it('Checkpoint-Woche: sechs Tage davor bis zum Tag', () => {
    expect(isCheckpointWeek(cps, '2027-01-18')).toBe(true);
    expect(isCheckpointWeek(cps, '2027-01-17')).toBe(false);
    expect(isCheckpointWeek(cps, '2027-03-21')).toBe(true);
    expect(isCheckpointWeek(cps, '2027-03-22')).toBe(false);
  });
});

describe('Messwerte: leer vs. 0', () => {
  it('leer ist unbekannt, 0 ist ein Wert, Komma geht', () => {
    expect(parseMeasurementValue('', field('pullups'))).toBe(null);
    expect(parseMeasurementValue('  ', field('pullups'))).toBe(null);
    expect(parseMeasurementValue('0', field('pullups'))).toBe(0);
    expect(parseMeasurementValue('72,5', field('weight_kg'))).toBe(72.5);
  });
  it('ungültig: Text, Bruch bei ganzzahlig, außerhalb des Bereichs', () => {
    expect(parseMeasurementValue('abc', field('weight_kg'))).toBe(undefined);
    expect(parseMeasurementValue('-1', field('weight_kg'))).toBe(undefined);
    expect(parseMeasurementValue('3,5', field('pullups'))).toBe(undefined);
    expect(parseMeasurementValue('0', field('recovery'))).toBe(undefined);
    expect(parseMeasurementValue('11', field('recovery'))).toBe(undefined);
  });
  it('Patch enthält nur Änderungen, leeres Feld löscht', () => {
    const existing = { weight_kg: 80, pullups: 0, steps: null };
    expect(measurementPatch({ weight_kg: '80', pullups: '', steps: '0' }, existing)).toEqual({
      body: { pullups: null, steps: 0 },
    });
    expect(measurementPatch({ weight_kg: 'x' }, existing)).toEqual({ invalid: ['weight_kg'] });
  });
});

describe('weightMean7 und latestValues', () => {
  const ms = [
    { local_date: '2027-01-10', weight_kg: 80, pullups: 0 },
    { local_date: '2027-01-08', weight_kg: 81, pullups: 3 },
    { local_date: '2027-01-04', weight_kg: null, pullups: 2 },
    { local_date: '2027-01-02', weight_kg: 83 },
  ];
  it('Mittel über heute und sechs Tage davor, Vorwoche getrennt', () => {
    expect(weightMean7(ms, '2027-01-10')).toEqual({ mean: 80.5, count: 2, previous: 83 });
    expect(weightMean7([], '2027-01-10')).toEqual({ mean: null, count: 0, previous: null });
  });
  it('letzter Wert je Feld, 0 zählt', () => {
    const latest = latestValues(ms);
    expect(latest.pullups).toEqual({ value: 0, local_date: '2027-01-10' });
    expect(latest.weight_kg.value).toBe(80);
    expect(latest.waist_cm).toBeUndefined();
  });
});

describe('progressionView v2', () => {
  it('Last beim Tragen in kg, Hinweise ohne Werte', () => {
    expect(formatProposalChange({ field: 'timed_targets.weight_kg', unit: 'kg', from: 10, to: 15 })).toBe('10 kg → 15 kg');
    expect(proposalHeadline({ kind: 'manual', apply: false })).toBe('Kein schwereres Gewicht vorhanden');
    expect(proposalEffect({ kind: 'harder', apply: false })).toMatch(/Hinweis/);
  });
});
