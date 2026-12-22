import { describe, it, expect } from 'vitest';
import plan from '../../../docs/plan-v2/foundation.v2.json' with { type: 'json' };
import { resolveSession } from 'shared';
import {
  intervalPause,
  intervalResume,
  intervalStart,
  intervalStop,
  intervalTick,
  restAfter,
  splitV2Phases,
  v2RowPayload,
} from './planV2Today.js';

const stage = { rounds: 2, work_seconds: 60, recovery_seconds: 30 };
const T0 = Date.parse('2026-12-29T08:00:00Z');

describe('splitV2Phases', () => {
  it('Dienstag: Auslaufen bleibt an seiner Stelle, Mobilität + Dehnungen am Schluss bilden den Cooldown', () => {
    const snap = resolveSession(plan, { scheduledDate: '2026-12-29', dayKey: 'ausdauer' });
    const { main, cooldown } = splitV2Phases(snap.exercises);
    expect(main.map((e) => e.id)).toEqual(['einlaufen', 'laufen', 'auslaufen', 'balance']);
    expect(cooldown.map((e) => e.id)).toEqual(['rotation', 'wand', 'knie-wand', 'hueftbeuger-b', 'brustdehnung-b']);
  });
});

describe('restAfter', () => {
  const uni = { unilateral: true, rest_seconds: 60 };
  it('einseitig: Pause erst nach beiden Seiten, nach dem letzten Satz keine', () => {
    expect(restAfter(uni, 1, 4)).toBe(0);
    expect(restAfter(uni, 2, 4)).toBe(60);
    expect(restAfter(uni, 4, 4)).toBe(0);
    expect(restAfter({ rest_seconds: 120 }, 1, 3)).toBe(120);
  });
});

describe('v2RowPayload', () => {
  it('Koffertragen: 10 kg als load_kg, weight_kg bleibt leer', () => {
    const koffer = { id: 'koffer', type: 'time', timed: { max_seconds: 45, weight_kg: 10 } };
    const p = v2RowPayload(koffer, { set_number: 1, duration: '30', set_type: 'working' });
    expect(p).toMatchObject({ load_kg: 10, weight_kg: null, duration_s: 30 });
  });
});

describe('Intervall-Timer', () => {
  it('rekonstruiert Segment und Runde aus der Endzeit (Hintergrund)', () => {
    const s = intervalStart(stage, T0);
    expect(intervalTick(stage, s, T0 + 70_000)).toMatchObject({ segment: 'recovery', round: 1, remaining_s: 20, elapsed_s: 70 });
    expect(intervalTick(stage, s, T0 + 100_000)).toMatchObject({ segment: 'work', round: 2, remaining_s: 50 });
    expect(intervalTick(stage, s, T0 + 999_000)).toMatchObject({ status: 'done', elapsed_s: 180 });
  });

  it('Pause hält die Restzeit, Fortsetzen rechnet ab dann', () => {
    const paused = intervalPause(stage, intervalStart(stage, T0), T0 + 20_000);
    expect(paused).toMatchObject({ status: 'paused', remaining_s: 40, ends_at: null });
    expect(intervalTick(stage, paused, T0 + 500_000)).toBe(paused);
    const resumed = intervalResume(paused, T0 + 600_000);
    expect(intervalTick(stage, resumed, T0 + 610_000)).toMatchObject({ round: 1, segment: 'work', remaining_s: 30 });
  });

  it('Stopp mittendrin = abgebrochen', () => {
    expect(intervalStop(stage, intervalStart(stage, T0), T0 + 5_000)).toMatchObject({ status: 'aborted' });
  });
});
