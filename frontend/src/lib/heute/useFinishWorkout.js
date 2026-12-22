import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api.js';
import { QUEUE_FINISHED_EVENT } from '../../offlineQueue.js';
import { summarizeSession } from '../completion.js';
import { applyReplacements } from '../exerciseSwap.js';
import { budgetDay } from '../planV2Today.js';
import { clearResumeState } from '../workoutResume.js';
import { buildRows, targetSetsFor } from '../workoutRows.js';

/** Einheit beenden: abschließen (auch offline eingereiht), verwerfen, Notiz sichern. */
export function useFinishWorkout({ plan, isV2, session, setSync, rest, setFocusExerciseId, setUndoStack, setSwapTarget }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    dayKey, setDayKey, setSlot, sessionId, setSessionId, forgetSession, reload, historyRes, setSetsByExercise,
    sessionStartedAt, setSessionStartedAt, v2Snapshot, v2Budget, replaced, setReplaced, setRpeByExercise,
    setReadinessHints, setLightMode, setLightOffer, note, setNote, setNoteOpen, setFinishError,
    closedSessionId, setClosedSessionId,
  } = session;
  const [finishPending, setFinishPending] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const [completion, setCompletion] = useState(null);
  const noteSaveRef = useRef(null);

  // Laufende Session komplett verwerfen — set_logs bleiben in der DB, zaehlen aber nirgends mehr.
  async function discardSession() {
    if (!sessionId) return;
    try {
      await api.post(`/sessions/${sessionId}/discard`);
    } catch {
      return;
    }
    setDiscardConfirm(false);
    forgetSession();
    rest.skip();
    clearResumeState();
    setUndoStack([]);
    setRpeByExercise({});
    setReadinessHints(null);
    setLightMode(false);
    setLightOffer(false);
    setNote('');
    setNoteOpen(false);
    setFocusExerciseId(null);
    setReplaced([]);
    setSwapTarget(null);
    queryClient.invalidateQueries({ queryKey: ['plan-schedule'] });
    if (isV2) {
      reload();
      queryClient.invalidateQueries({ queryKey: ['sessions-recent'] });
      return;
    }
    // Rows zurück auf Planwerte — auch getauschte Übungen fallen damit weg.
    const dayPlan = plan?.days?.find((d) => d.key === dayKey);
    setSetsByExercise(
      Object.fromEntries(
        (dayPlan?.exercises ?? []).map((ex) => [ex.id, buildRows(ex, targetSetsFor(historyRes, ex.id), null, false)])
      )
    );
    queryClient.invalidateQueries({ queryKey: ['sessions-recent'] });
  }

  async function finishWorkout() {
    if (finishPending) return;
    setFinishPending(true);
    setFinishError(null);
    try {
      const outcome = await setSync.finish(sessionId, { note: note.trim() || null });
      if (outcome.queued) {
        clearTimeout(noteSaveRef.current);
        rest.skip();
        clearResumeState();
        setFocusExerciseId(null);
        setClosedSessionId(sessionId);
        return;
      }
      showCompletion(outcome.result);
    } catch (err) {
      setFinishError(
        err?.code === 'blocked'
          ? 'Der Server hat eine Änderung abgelehnt. Oben erneut senden oder verwerfen, dann abschließen.'
          : err?.status === 409
            ? 'Diese Einheit wurde auf einem anderen Gerät verworfen.'
            : 'Abschließen fehlgeschlagen. Bitte erneut versuchen.'
      );
    } finally {
      setFinishPending(false);
    }
  }

  function refreshAfterFinish() {
    return Promise.all(
      ['history', 'sessions-recent', 'sessions-range', 'sessions-recap', 'stats', 'progress-summary', 'progression-proposals', 'plan-schedule', 'plan-slots'].map(
        (key) => queryClient.invalidateQueries({ queryKey: [key] })
      )
    );
  }

  function showCompletion(res) {
    refreshAfterFinish();
    clearTimeout(noteSaveRef.current);
    rest.skip();
    clearResumeState();
    const dayPlan = applyReplacements(isV2 ? budgetDay(v2Snapshot, v2Budget) : plan?.days?.find((d) => d.key === dayKey), replaced);
    setCompletion({
      session_id: res.session_id,
      summary: res.summary,
      evaluation: res.evaluation,
      records: res.new_records ?? [],
      day_name: dayPlan?.name ?? 'Workout',
      stats: summarizeSession(dayPlan, res.summary, sessionStartedAt ? Date.now() - sessionStartedAt : null),
    });
  }

  // Der offline eingereihte Abschluss ist beim Server: genau einmal zeigen.
  // Hat ein anderer Tab ihn schon gemeldet (already_finished), nur aufräumen.
  const queueFinishedRef = useRef(null);
  queueFinishedRef.current = async (finished) => {
    const own = finished.find((f) => f.sessionId === closedSessionId);
    if (own && !own.result?.already_finished) {
      showCompletion(own.result);
      return;
    }
    await refreshAfterFinish();
    if (!own) return;
    setClosedSessionId(null);
    setSessionId(null);
    setSessionStartedAt(null);
    setSlot(null);
    setDayKey(null);
  };
  useEffect(() => {
    const onFinished = (e) => queueFinishedRef.current(e.detail);
    window.addEventListener(QUEUE_FINISHED_EVENT, onFinished);
    return () => window.removeEventListener(QUEUE_FINISHED_EVENT, onFinished);
  }, []);

  // Notiz verzögert speichern, damit ein Reload mitten im Training sie behält.
  function updateNote(value) {
    setNote(value);
    clearTimeout(noteSaveRef.current);
    if (!sessionId) return;
    noteSaveRef.current = setTimeout(() => {
      api.post(`/sessions/${sessionId}/note`, { note: value.trim() || null }).catch(() => {});
    }, 800);
  }

  // Identität muss stabil bleiben, sonst startet der Auto-Weiter-Timer im Overlay neu.
  const leaveCompletion = useCallback(() => {
    if (!completion) return;
    setCompletion(null);
    navigate(`/session/${completion.session_id}/auswertung`, {
      state: {
        summary: completion.summary,
        evaluation: completion.evaluation,
        // Für die Share-Card direkt nach dem Finish — Rekorde gibt es nur hier.
        records: completion.records,
        stats: completion.stats,
        day_name: completion.day_name,
      },
    });
  }, [completion, navigate]);

  return { finishPending, discardConfirm, setDiscardConfirm, completion, discardSession, finishWorkout, updateNote, leaveCompletion };
}
