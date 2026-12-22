import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { newEventId, restAfter, v2RowPayload } from '../planV2Today.js';
import { activeIndex, addRow, editRow, removeOpenRow, rowPayload, setLogged } from '../workoutRows.js';

/** Sätze, Anstrengung und Intervalle loggen, ändern und zurücknehmen. */
export function useSetLogging({ plan, isV2, session, setSync, rest, setFocusExerciseId }) {
  const {
    sessionId, ensureSession, setsByExercise, setSetsByExercise, sessionStartedAt, setSessionStartedAt,
    replaced, v2Snapshot, setIntervalProgress, setRirByExercise, rpeByExercise, setRpeByExercise,
  } = session;
  const [undoStack, setUndoStack] = useState([]);
  const setsRef = useRef({});
  useEffect(() => {
    setsRef.current = setsByExercise;
  }, [setsByExercise]);
  const replacedExerciseById = new Map(replaced.map((r) => [r.exercise.id, r.exercise]));

  async function toggleSet(exercise, index) {
    const row = setsByExercise[exercise.id][index];
    const nextLogged = !row.logged;

    const setKey = {
      exercise_id: exercise.id,
      set_number: row.set_number,
    };

    let sid;
    try {
      sid = await ensureSession();
    } catch {
      return; // Session-Start fehlgeschlagen — Haken bleibt unverändert
    }

    if (nextLogged) await setSync.save(sid, isV2 ? v2RowPayload(exercise, row) : rowPayload(exercise, row));
    else await setSync.remove(sid, setKey);

    setSetsByExercise((prev) => ({
      ...prev,
      [exercise.id]: setLogged(prev[exercise.id], index, nextLogged),
    }));

    if (nextLogged) {
      if (!sessionStartedAt) setSessionStartedAt(Date.now());
      if (!isV2) rest.start();
      else {
        const seconds = restAfter(exercise, row.set_number, setsByExercise[exercise.id].length);
        if (seconds) rest.start(seconds);
      }
      setUndoStack((prev) => [...prev, { exerciseId: exercise.id, index }]);
    } else {
      const stillLogged = Object.entries(setsByExercise).some(([exId, rows]) =>
        rows.some((s, i) => s.logged && !(exId === exercise.id && i === index))
      );
      if (!stillLogged) setSessionStartedAt(null);
    }
  }

  // Erledigter Satz nachträglich geändert: entprellt neu speichern, mit dem
  // Stand der Zeile zum Sendezeitpunkt.
  function schedulePersist(exercise, index) {
    if (!sessionId) return;
    setSync.saveLater(sessionId, `${exercise.id}:${index}`, () => {
      const row = setsRef.current[exercise.id]?.[index];
      if (!row?.logged) return null;
      return isV2 ? v2RowPayload(exercise, row) : rowPayload(exercise, row);
    });
  }

  // Wert eines Satzes ändern. Gerechnet wird im State-Update selbst, damit
  // schnelle Trommel-Schritte nicht auf einem veralteten Render-Wert landen.
  function editSet(exercise, index, field, change) {
    setSetsByExercise((prev) => ({ ...prev, [exercise.id]: editRow(exercise, prev[exercise.id], index, field, change) }));
    if (setsByExercise[exercise.id]?.[index]?.logged) schedulePersist(exercise, index);
  }

  function currentSetIndexFor(exerciseId) {
    return activeIndex(setsByExercise[exerciseId] ?? []);
  }

  async function handleLogFocusSet(exercise) {
    const rows = setsByExercise[exercise.id] ?? [];
    const targetIndex = currentSetIndexFor(exercise.id);
    const isLast = targetIndex === rows.length - 1;
    await toggleSet(exercise, targetIndex);
    if (isLast) {
      setTimeout(() => setFocusExerciseId(null), 350);
    }
  }

  async function undoLastSet() {
    const last = undoStack[undoStack.length - 1];
    if (!last || !plan) return;
    let exercise = replacedExerciseById.get(last.exerciseId) ?? v2Snapshot?.exercises.find((e) => e.id === last.exerciseId) ?? null;
    for (const d of plan.days ?? []) {
      if (exercise) break;
      exercise = d.exercises?.find((e) => e.id === last.exerciseId);
    }
    if (!exercise) return;
    setUndoStack((prev) => prev.slice(0, -1));
    await toggleSet(exercise, last.index);
  }

  // RIR 0–5 oder unbekannt (null). Endgültiger Wert mit stabiler event_id, offline in der Queue.
  async function setRir(exercise, value) {
    let sid;
    try {
      sid = await ensureSession();
    } catch {
      return;
    }
    setRirByExercise((prev) => ({ ...prev, [exercise.id]: value }));
    await setSync.event(sid, 'rpe', { exercise_id: exercise.id, rpe: null, rir: value, event_id: `rir-${newEventId()}` });
  }

  async function reportInterval(exercise, progress) {
    let sid;
    try {
      sid = await ensureSession();
    } catch {
      return;
    }
    const payload = {
      exercise_id: exercise.id,
      event_id: `iv-${sid}-${exercise.id}-${progress.seq}`,
      seq: progress.seq,
      status: progress.status,
      segment: progress.segment,
      round: progress.round,
      remaining_s: progress.remaining_s,
      ends_at: progress.ends_at,
      elapsed_s: progress.elapsed_s,
    };
    setIntervalProgress((prev) => ({ ...prev, [exercise.id]: payload }));
    await setSync.event(sid, 'interval', payload);
  }

  // Intervall beendet: tatsächliche Dauer als Satz loggen (zählt für die Einheit).
  async function finishInterval(exercise, progress) {
    const sid = await ensureSession().catch(() => null);
    if (!sid || !progress.elapsed_s) return;
    const row = { ...setsByExercise[exercise.id]?.[0], set_number: 1, duration: String(progress.elapsed_s) };
    await setSync.save(sid, { ...v2RowPayload(exercise, row), duration_s: progress.elapsed_s });
    setSetsByExercise((prev) => ({
      ...prev,
      [exercise.id]: (prev[exercise.id] ?? [row]).map((r, i) => (i === 0 ? { ...r, ...row, logged: true } : r)),
    }));
    if (!sessionStartedAt) setSessionStartedAt(Date.now());
  }

  function addExtraSet(exercise) {
    setSetsByExercise((prev) => ({ ...prev, [exercise.id]: addRow(exercise, prev[exercise.id]) }));
  }

  // Nur offene Sätze am Ende der Reihe — geloggte nimmt „Rückgängig" zurück.
  function deleteOpenSet(exercise, index) {
    setSetsByExercise((prev) => ({ ...prev, [exercise.id]: removeOpenRow(prev[exercise.id], index) }));
  }

  // RPE ist optionale Zusatzinfo — bei Fehlern wird die Auswahl zurückgerollt.
  async function toggleRpe(exercise, value) {
    const current = rpeByExercise[exercise.id] ?? null;
    const next = current === value ? null : value;

    let sid;
    try {
      sid = await ensureSession();
    } catch {
      return;
    }

    setRpeByExercise((prev) => ({ ...prev, [exercise.id]: next }));
    try {
      await api.post(`/sessions/${sid}/rpe`, { exercise_id: exercise.id, rpe: next });
    } catch {
      setRpeByExercise((prev) => ({ ...prev, [exercise.id]: current }));
    }
  }

  return {
    undoStack, setUndoStack, toggleSet, editSet, handleLogFocusSet, undoLastSet,
    addExtraSet, deleteOpenSet, setRir, toggleRpe, reportInterval, finishInterval,
  };
}
