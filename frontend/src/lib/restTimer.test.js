import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  remainingSeconds,
  startRestTimer,
  extendRestTimer,
  pauseRestTimer,
  resumeRestTimer,
  runCountdown,
} from './restTimer.js';

describe('restTimer', () => {
  it('counts down based on target timestamp', () => {
    const state = startRestTimer(90);
    expect(remainingSeconds(state)).toBeGreaterThanOrEqual(89);
    expect(remainingSeconds(state)).toBeLessThanOrEqual(90);
  });

  it('extends timer by 30 seconds', () => {
    const state = startRestTimer(10);
    const extended = extendRestTimer(state, 30);
    expect(remainingSeconds(extended)).toBeGreaterThanOrEqual(39);
  });

  it('pauses and resumes preserving remaining time', () => {
    const state = startRestTimer(60);
    const paused = pauseRestTimer(state);
    const remainingAtPause = remainingSeconds(paused);
    const resumed = resumeRestTimer(paused);
    expect(remainingSeconds(resumed)).toBeGreaterThanOrEqual(remainingAtPause - 1);
  });
});

describe('runCountdown', () => {
  afterEach(() => vi.useRealTimers());

  it('tickt sofort und dann nur bei geänderter Zahl, meldet das Ende genau einmal', () => {
    vi.useFakeTimers();
    const ticks = [];
    const onDone = vi.fn();
    runCountdown(startRestTimer(2), { onTick: (left) => ticks.push(left), onDone });
    expect(ticks).toEqual([2]);
    vi.advanceTimersByTime(1500);
    expect(ticks).toEqual([2, 1]);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(ticks.at(-1)).toBe(0);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('schon abgelaufen: Ende sofort, kein Intervall', () => {
    vi.useFakeTimers();
    const onTick = vi.fn();
    const onDone = vi.fn();
    runCountdown(startRestTimer(0), { onTick, onDone });
    vi.advanceTimersByTime(3000);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('Stopp-Funktion beendet den Lauf ohne Ende-Meldung', () => {
    vi.useFakeTimers();
    const onTick = vi.fn();
    const onDone = vi.fn();
    const stop = runCountdown(startRestTimer(10), { onTick, onDone });
    stop();
    vi.advanceTimersByTime(20000);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});
