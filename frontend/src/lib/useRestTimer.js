import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { timerPushWanted } from './push.js';
import { REST_DEFAULT_SECONDS, isRestTimerActive, remainingSeconds, runCountdown, startRestTimer } from './restTimer.js';
import { playRestEnd, playTick, unlockAudio } from './workoutSounds.js';

/**
 * Der Pausen-Timer eines Workouts: Zustand, Sekunden-Tick, Töne (letzte 5 s
 * und Ende) und der Push, wenn die App währenddessen in den Hintergrund geht.
 * `state` ist der Timestamp-Zustand aus restTimer.js (für Pause/+15 s und
 * zum Fortsetzen nach einem Neustart).
 */
export function useRestTimer() {
  const [state, setState] = useState(null);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!state || state.pausedAtMs) return undefined;
    return runCountdown(state, {
      onTick: (left) => {
        setSeconds(left);
        if (left > 0 && left <= 5) playTick();
      },
      onDone: () => {
        playRestEnd();
        setState(null);
      },
    });
  }, [state]);

  // Push nur planen, wenn die App in den Hintergrund geht (Bildschirm sperren
  // o. Ä.) — im Vordergrund übernimmt der lokale Ton.
  useEffect(() => {
    if (!timerPushWanted()) return undefined;
    function onVisibility() {
      if (document.visibilityState === 'hidden') {
        const left = state && !state.pausedAtMs ? remainingSeconds(state) : 0;
        if (left >= 5) api.post('/push/timer', { seconds: left }).catch(() => {});
      } else {
        api.delete('/push/timer').catch(() => {});
      }
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [state]);

  return {
    state,
    seconds,
    active: isRestTimerActive(state),
    set: setState,
    skip: () => setState(null),
    start(durationSeconds = REST_DEFAULT_SECONDS) {
      unlockAudio();
      setState(startRestTimer(durationSeconds));
    },
  };
}
