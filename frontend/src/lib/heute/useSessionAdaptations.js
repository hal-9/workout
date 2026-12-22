import { useEffect, useRef, useState } from 'react';
import { resolveSession } from 'shared';
import { recoveryOffer } from 'shared/recovery';
import { api } from '../../api.js';
import { applyReplacements, buildReplacement } from '../exerciseSwap.js';
import { budgetDay, fitRows } from '../planV2Today.js';
import { readinessAdaptations } from '../readiness.js';
import { buildRows, rebuildOpenRows, targetSetsFor } from '../workoutRows.js';

/** Anpassungen nur für diese Einheit: Tausch, Überspringen, Modus, Zeitbudget, Tagesform. */
export function useSessionAdaptations({ plan, isV2, v2View, session, setSync, isOnline, focusExerciseId, setFocusExerciseId }) {
  const {
    dayKey, slot, sessionId, ensureSession, historyRes, setSetsByExercise, replaced, setReplaced, skipped, setSkipped,
    v2Mode, setV2Mode, v2Alternatives, setV2Alternatives, v2Snapshot, setV2Snapshot, setV2Budget,
    lightMode, setLightMode, setLightOffer, setReadinessHints, setFinishError,
  } = session;
  const [swapTarget, setSwapTarget] = useState(null);

  // Übungs-Tausch (nur diese Session). Der Ersatz übernimmt die Satzzahl des
  // Originals, loggt aber unter eigener Id — Historie des Originals bleibt sauber.
  function persistReplaced(next) {
    ensureSession()
      .then((sid) => api.post(`/sessions/${sid}/adaptations`, { replaced: next }))
      .catch(() => {
        /* best effort — lokal bereits aktiv, Reload verliert den Tausch */
      });
  }

  async function applySwap(current, entry) {
    const planDayRaw = plan?.days?.find((d) => d.key === dayKey);
    const originalId = replaced.find((r) => r.exercise.id === current.id)?.original_id ?? current.id;
    const original = planDayRaw?.exercises.find((e) => e.id === originalId) ?? current;
    const planIds = new Set((plan?.days ?? []).flatMap((d) => d.exercises.map((e) => e.id)));
    const replacement = buildReplacement(original, entry, planIds);
    const next = [...replaced.filter((r) => r.original_id !== originalId), { original_id: originalId, exercise: replacement }];

    let prefill = null;
    try {
      const res = await api.get(
        `/history?day_key=${encodeURIComponent(dayKey)}&exercise_ids=${encodeURIComponent(replacement.id)}`
      );
      prefill = targetSetsFor(res, replacement.id) ?? null;
    } catch {
      /* ohne Prefill weiter */
    }
    setSetsByExercise((prev) => ({ ...prev, [replacement.id]: buildRows(replacement, prefill, null, lightMode) }));
    setReplaced(next);
    setSwapTarget(null);
    if (focusExerciseId === current.id) setFocusExerciseId(replacement.id);
    persistReplaced(next);
  }

  function revertSwap(current) {
    const entry = replaced.find((r) => r.exercise.id === current.id);
    if (!entry) return;
    const planDayRaw = plan?.days?.find((d) => d.key === dayKey);
    const original = planDayRaw?.exercises.find((e) => e.id === entry.original_id);
    const next = replaced.filter((r) => r.original_id !== entry.original_id);
    if (original) {
      setSetsByExercise((prev) =>
        prev[original.id]
          ? prev
          : { ...prev, [original.id]: buildRows(original, targetSetsFor(historyRes, original.id), null, lightMode) }
      );
    }
    setReplaced(next);
    setSwapTarget(null);
    if (focusExerciseId === current.id && original) setFocusExerciseId(original.id);
    persistReplaced(next);
  }

  // Überspringen löscht nichts: geloggte Sätze bleiben, offene zählen nicht mehr als Soll.
  function saveSkipped(next) {
    setSkipped(next);
    ensureSession()
      .then((sid) => api.post(`/sessions/${sid}/adaptations`, { skipped: next }))
      .catch(() => {
        /* lokal aktiv; ohne Netz verliert ein Reload das Überspringen, nie einen Satz */
      });
  }

  function skipExercise(exercise) {
    setSwapTarget(null);
    setFocusExerciseId(null);
    saveSkipped([...skipped, exercise.id]);
  }

  async function handleReadiness(readiness) {
    let sid = sessionId;
    if (!sid) {
      try {
        sid = await ensureSession();
      } catch {
        return;
      }
    }
    try {
      await api.post(`/sessions/${sid}/readiness`, readiness);
      setReadinessHints(readinessAdaptations(readiness));
      if (recoveryOffer(readiness).light && !lightMode) setLightOffer(true);
    } catch {
      /* optional */
    }
  }

  // v2: Modus bzw. geplante Variante vor dem ersten Satz ändern. Mit Session
  // rechnet der Server neu (danach gesperrt), sonst die lokale Vorschau.
  async function changeV2(next) {
    const mode = next.mode ?? v2Mode;
    const alternatives = next.alternatives ?? v2Alternatives ?? v2View?.user_state?.alternatives ?? [];
    let snapshot;
    if (sessionId) {
      try {
        snapshot = (await api.post(`/sessions/${sessionId}/resolve`, next)).resolved;
      } catch {
        setFinishError('Änderung nicht möglich — nach dem ersten Satz ist die Einheit festgelegt.');
        return;
      }
    } else {
      snapshot = resolveSession(plan, {
        scheduledDate: slot.date,
        dayKey: slot.day_key,
        mode,
        state: { ...v2View?.user_state, alternatives },
      });
    }
    setFinishError(null);
    setV2Mode(mode);
    setV2Alternatives(alternatives);
    setV2Snapshot(snapshot);
    setV2Budget(null);
    setLightOffer(false);
    setSetsByExercise(
      Object.fromEntries(
        snapshot.exercises.map((ex) => [ex.id, buildRows(ex, targetSetsFor(historyRes, ex.id), null, false)])
      )
    );
  }

  // Kürzung (oder null = Original) auf Tag und offene Zeilen anwenden.
  function applyBudgetLocally(budget) {
    setV2Budget(budget);
    const next = applyReplacements(budgetDay(v2Snapshot, budget), replaced);
    setSetsByExercise((prev) => ({
      ...prev,
      ...Object.fromEntries(next.exercises.map((ex) => [ex.id, fitRows(ex, targetSetsFor(historyRes, ex.id), prev[ex.id])])),
    }));
  }

  // Alles Lokale zuerst zum Server: die Vorschau muss jeden geloggten Satz kennen.
  async function previewBudget(budget) {
    if (sessionId) {
      await setSync.flush();
      return api.post('/sessions/preview', { session_id: sessionId, budget });
    }
    return api.post('/sessions/preview', {
      plan_id: plan.plan_id,
      scheduled_date: slot.date,
      day_key: slot.day_key,
      mode: v2Mode,
      alternatives: v2Alternatives ?? v2View?.user_state?.alternatives ?? [],
      budget,
    });
  }

  async function confirmBudget(preview) {
    if (sessionId) {
      const res = await api.post(`/sessions/${sessionId}/budget`, { budget: preview.budget, version: preview.version });
      applyBudgetLocally(res.adaptations.budget ?? null);
      return;
    }
    if (preview.mode === 'short') return changeV2({ mode: 'short' });
    applyBudgetLocally(
      preview.budget == null
        ? null
        : {
            minutes: preview.budget,
            removed: preview.removed.map((r) => r.exercise_id),
            sets: Object.fromEntries(preview.reduced.map((r) => [r.exercise_id, r.to])),
          }
    );
  }

  // Reise mit Zeitbudget: die Kürzung ist vorbereitet, änderbar wie jede andere.
  const travelBudget = isV2 && !sessionId && slot ? v2View?.slots.find((s) => s.date === slot.date && s.day_key === slot.day_key)?.travel?.budget ?? null : null;
  const travelAppliedRef = useRef(null);
  const snapshotReady = v2Snapshot?.scheduled_date === slot?.date && Boolean(v2Snapshot);
  useEffect(() => {
    const key = travelBudget && snapshotReady ? `${slot.date}|${travelBudget}` : null;
    if (!key || travelAppliedRef.current === key || !isOnline) return;
    travelAppliedRef.current = key;
    previewBudget(travelBudget).then(confirmBudget).catch(() => {
      /* ohne Vorschau bleibt die ganze Einheit stehen */
    });
  }, [travelBudget, snapshotReady, isOnline]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leichte Version an/aus: ungeloggte Rows werden neu aus dem (ggf. reduzierten) Plan
  // aufgebaut, geloggte Sätze bleiben unangetastet. Persistenz best effort.
  async function applyLightMode(next) {
    if (isV2) return changeV2({ mode: next ? 'light' : 'normal' });
    setLightMode(next);
    setLightOffer(false);
    const dayPlan = applyReplacements(plan?.days?.find((d) => d.key === dayKey), replaced);
    setSetsByExercise((prev) => {
      const out = {};
      for (const ex of dayPlan?.exercises ?? []) {
        out[ex.id] = rebuildOpenRows(ex, targetSetsFor(historyRes, ex.id), prev[ex.id], next);
      }
      return out;
    });
    try {
      const sid = await ensureSession();
      await api.post(`/sessions/${sid}/adaptations`, { light: next });
    } catch {
      /* optional — lokal bereits aktiv */
    }
  }

  return {
    swapTarget, setSwapTarget, applySwap, revertSwap, saveSkipped, skipExercise,
    changeV2, previewBudget, confirmBudget, applyLightMode, handleReadiness,
  };
}
