import { useEffect, useRef, useState } from 'react';
import { lightenExercise } from '../lightMode.js';
import { loadResumeState, saveResumeState } from '../workoutResume.js';
import { activeIndex, missingTargets } from '../workoutRows.js';

/** Offene Übungskarte samt Wiederaufnahme nach App-Neustart. */
export function useExerciseFocus({ plan, session, rest }) {
  const { sessionId, setsByExercise, setSetsByExercise, lightMode, replaced, v2Snapshot } = session;
  const [focusExerciseId, setFocusExerciseId] = useState(null);
  const resumeAppliedRef = useRef(false);

  // App mitten im Workout geschlossen: Fokus-Übung und laufende Pause kommen
  // zurück, sobald die Session wieder bekannt ist.
  useEffect(() => {
    if (!sessionId || resumeAppliedRef.current) return;
    resumeAppliedRef.current = true;
    const saved = loadResumeState(sessionId);
    if (!saved) return;
    if (saved.rest) rest.set(saved.rest);
    if (saved.focusExerciseId) setFocusExerciseId(saved.focusExerciseId);
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sessionId) return;
    saveResumeState(sessionId, { focusExerciseId, rest: rest.state });
  }, [sessionId, focusExerciseId, rest.state]);

  // Fokus-Ansicht zeigt eine vorausgefüllte Zahl an — der State muss diesen Wert
  // tatsächlich tragen, sonst postet "Satz geschafft" einen leeren Wert.
  useEffect(() => {
    if (!focusExerciseId) return;
    const rows = setsByExercise[focusExerciseId];
    if (!rows) return;
    let exercise =
      replaced.find((r) => r.exercise.id === focusExerciseId)?.exercise ??
      v2Snapshot?.exercises.find((e) => e.id === focusExerciseId) ??
      plan?.days?.flatMap((d) => d.exercises ?? []).find((e) => e.id === focusExerciseId);
    if (!exercise) return;
    if (lightMode) exercise = lightenExercise(exercise);
    const targetIndex = activeIndex(rows);
    const row = rows[targetIndex];
    if (!row) return;
    const updates = missingTargets(exercise, row);

    if (Object.keys(updates).length) {
      setSetsByExercise((prev) => ({
        ...prev,
        [focusExerciseId]: prev[focusExerciseId].map((r, i) => (i === targetIndex ? { ...r, ...updates } : r)),
      }));
    }
  }, [focusExerciseId, setsByExercise, plan, lightMode, replaced, v2Snapshot, setSetsByExercise]);

  return [focusExerciseId, setFocusExerciseId];
}
