/** Timestamp-based rest timer — survives background tab throttling. */
export const REST_DEFAULT_SECONDS = 60;

export function createRestTimerState(targetTimestampMs, pausedAtMs = null, totalSeconds = null) {
  return { targetTimestampMs, pausedAtMs, totalSeconds };
}

export function remainingSeconds(state) {
  if (!state?.targetTimestampMs) return 0;
  if (state.pausedAtMs) {
    const pausedRemaining = Math.ceil((state.targetTimestampMs - state.pausedAtMs) / 1000);
    return Math.max(0, pausedRemaining);
  }
  return Math.max(0, Math.ceil((state.targetTimestampMs - Date.now()) / 1000));
}

export function startRestTimer(durationSeconds) {
  return createRestTimerState(Date.now() + durationSeconds * 1000, null, durationSeconds);
}

export function extendRestTimer(state, extraSeconds = 30) {
  const current = remainingSeconds(state);
  const total = (state?.totalSeconds ?? current) + extraSeconds;
  return createRestTimerState(Date.now() + (current + extraSeconds) * 1000, null, total);
}

export function pauseRestTimer(state) {
  if (!state || state.pausedAtMs) return state;
  return { ...state, pausedAtMs: Date.now() };
}

export function resumeRestTimer(state) {
  if (!state?.pausedAtMs) return state;
  const remaining = Math.max(0, Math.ceil((state.targetTimestampMs - state.pausedAtMs) / 1000));
  return createRestTimerState(Date.now() + remaining * 1000, null, state.totalSeconds);
}

export function isRestTimerActive(state) {
  return state && remainingSeconds(state) > 0;
}

/**
 * Lässt einen Countdown laufen: `onTick(left)` sofort und danach alle
 * `intervalMs` (nur bei geänderter Zahl), `onDone()` genau einmal bei Ablauf. Gibt die Stopp-Funktion
 * zurück. Pausierte Timer startet der Aufrufer gar nicht erst.
 */
export function runCountdown(state, { onTick, onDone }, intervalMs = 500) {
  let id = null;
  let lastLeft = null;
  const tick = () => {
    const left = remainingSeconds(state);
    if (left !== lastLeft) {
      lastLeft = left;
      onTick(left);
    }
    if (left > 0) return true;
    stop();
    onDone();
    return false;
  };
  // Beim Entsperren sofort nachziehen, statt aufs nächste Intervall zu warten.
  const onVisible = () => {
    if (document.visibilityState === 'visible') tick();
  };
  const stop = () => {
    clearInterval(id);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  };
  if (tick()) {
    id = setInterval(tick, intervalMs);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  }
  return stop;
}
