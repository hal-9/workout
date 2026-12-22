import { describe, it, expect } from 'vitest';
import { parsePlan } from 'shared';
import fixture from '../../../docs/plan-v2/foundation.v2.json';
import { clonePlan, plansEqual, preparePlanForSave } from './planDefaults.js';
import { planV2Summary } from './planV2View.js';
import { validatePlan } from './planValidation.js';

// Wie der Server speichert: Zod-Ausgabe; GET /plan hängt plan_id an.
const stored = parsePlan(fixture).data;
const fromApi = { ...clonePlan(stored), plan_id: 7 };

describe('preparePlanForSave v2', () => {
  it('Golden Fixture übersteht den Editor-Speicherpfad unverändert', () => {
    const prepared = preparePlanForSave(clonePlan(fromApi));
    const validation = validatePlan(prepared);
    expect(validation.ok).toBe(true);
    expect(validation.data).toEqual(fixture);
    // Server vergleicht JSON-Strings → auch Feldreihenfolge muss passen (unchanged: true).
    expect(JSON.stringify(validation.data)).toBe(JSON.stringify(stored));
    expect(prepared).not.toHaveProperty('plan_id');
  });

  it('wandelt Editor-Strings in Zahlen und lässt alles andere stehen', () => {
    const draft = clonePlan(fromApi);
    draft.days[0].exercises[1].sets = '2';
    draft.days[0].minutes = ['60', '75'];
    draft.short_day.exercises[0].rest_seconds = '45';
    draft.weeks = '12';
    const prepared = preparePlanForSave(draft);
    expect(prepared.days[0].exercises[1].sets).toBe(2);
    expect(prepared.days[0].minutes).toEqual([60, 75]);
    expect(prepared.short_day.exercises[0].rest_seconds).toBe(45);
    expect(prepared.weeks).toBe(12);
    expect(validatePlan(prepared).ok).toBe(true);
    expect(prepared.intervals).toEqual(fixture.intervals);
    expect(prepared.alternatives).toEqual(fixture.alternatives);
  });

  it('plansEqual erkennt unveränderten v2-Plan trotz plan_id', () => {
    expect(plansEqual(fromApi, stored)).toBe(true);
    const changed = clonePlan(fromApi);
    changed.days[1].name = 'Anders';
    expect(plansEqual(changed, stored)).toBe(false);
  });

  it('v2-Fehler kommen mit deutschem Ort', () => {
    const broken = clonePlan(stored);
    broken.days[0].exercises[0].rest_seconds = 9999;
    const result = validatePlan(broken);
    expect(result.ok).toBe(false);
    expect(result.errors[0].message).toMatch(/^Tag 1, Übung 1, Pause: /);
  });

  it('Zusammenfassung: 4 Tage, 48 Termine, Ende 21.03.2027', () => {
    const summary = planV2Summary(stored);
    expect(summary.days.map((d) => d.weekday)).toEqual(['mon', 'tue', 'thu', 'sat']);
    expect(summary.slots).toBe(48);
    expect(summary.end_date).toBe('2027-03-21');
    expect(summary.dumbbells_kg).toEqual([2.5, 5, 7.5, 10, 15]);
  });
});

describe('preparePlanForSave v1 (unverändert)', () => {
  const v1 = {
    schema_version: 1,
    name: ' Mein Plan ',
    music_url: '',
    plan_id: 3,
    days: [
      {
        key: 'a',
        name: 'Tag A ',
        focus: '',
        weekday: null,
        exercises: [
          { id: 'x', name: 'Rudern', muscle: 'Rücken', type: 'wt', sets: '3', target_reps: '8-12', target_seconds: 30, default_weight_kg: '10', cue: '', video_query: '', phase: 'warmup' },
        ],
      },
    ],
  };

  it('normalisiert wie bisher auf v1', () => {
    const prepared = preparePlanForSave(v1);
    expect(prepared).toEqual({
      schema_version: 1,
      name: 'Mein Plan',
      music_url: null,
      days: [
        {
          key: 'a',
          name: 'Tag A',
          focus: '',
          weekday: null,
          exercises: [
            { id: 'x', name: 'Rudern', muscle: 'Rücken', type: 'wt', sets: 3, target_reps: '8-12', target_seconds: null, default_weight_kg: 10, cue: '', video_query: '', phase: 'main', zones: undefined, equipment: undefined, progression: undefined },
          ],
        },
      ],
    });
    expect(validatePlan(prepared).ok).toBe(true);
  });
});
