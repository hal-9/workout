import { describe, it, expect } from 'vitest';
import { parsePlan, V2_PHASES, V2_RULES } from 'shared';
import { buildPlanPrompt, buildPlanPromptV2, EXAMPLE_V2, V2_FIELDS } from './planPrompt.js';

describe('buildPlanPromptV2', () => {
  const prompt = buildPlanPromptV2({ daysPerWeek: 4, equipment: new Set(['kurzhantel']) });

  it('nennt alle v2-Felder, Regeln und Phasen aus dem zentralen Schema', () => {
    for (const key of [...V2_FIELDS.plan, ...V2_FIELDS.day, ...V2_FIELDS.exercise, ...V2_FIELDS.block, ...V2_FIELDS.stage]) {
      expect(prompt).toContain(`\`${key}\``);
    }
    for (const value of [...V2_RULES, ...V2_PHASES]) expect(prompt).toContain(`\`${value}\``);
    expect(V2_FIELDS.plan).toContain('short_day');
    expect(prompt).toContain('`schema_version` ist die Zahl 2');
  });

  it('Beispielplan ist gültig', () => {
    expect(parsePlan(EXAMPLE_V2).success).toBe(true);
  });

  it('v1-Prompt bleibt bei Version 1', () => {
    expect(buildPlanPrompt()).toContain('`schema_version` ist immer die Zahl 1');
    expect(buildPlanPrompt()).not.toContain('short_day');
  });
});
