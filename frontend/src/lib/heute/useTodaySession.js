import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { resolveSession } from 'shared';
import { api } from '../../api.js';
import { getQueuedSets, mergeQueuedSets } from '../../offlineQueue.js';
import { parseUtc } from '../dates.js';
import { applyReplacements } from '../exerciseSwap.js';
import { cacheGet, cacheSet, isOfflineError } from '../offlineCache.js';
import { budgetDay, newEventId, pickSlot } from '../planV2Today.js';
import { readinessAdaptations } from '../readiness.js';
import { buildRows, targetSetsFor } from '../workoutRows.js';

/**
 * Die gewählte Einheit und ihre Session: Auswahl, Laden bzw. Wiederaufnehmen,
 * Start. Alles, was `load` zurücksetzt, liegt hier; die übrigen Hooks ändern es
 * über die Setter.
 */
export function useTodaySession({ plan, recent, isV2, v2View, nextDayKey, freshActiveSession }) {
  const queryClient = useQueryClient();
  const [dayKey, setDayKey] = useState(null);
  // v2: gewählter Termin, Modus vor dem Start, Varianten und der Snapshot, aus dem die Rows stammen.
  const [slot, setSlot] = useState(null);
  const [v2Mode, setV2Mode] = useState('normal');
  const [v2Alternatives, setV2Alternatives] = useState(null);
  const [v2Snapshot, setV2Snapshot] = useState(null);
  // Zeitbudget: { minutes, removed, sets } — vor dem Start lokal, danach in der Session.
  const [v2Budget, setV2Budget] = useState(null);
  // Heute übersprungene Übungen (Schmerz, Gerät belegt) — nur diese Session.
  const [skipped, setSkipped] = useState([]);
  const [rirByExercise, setRirByExercise] = useState({});
  const [intervalProgress, setIntervalProgress] = useState({});
  const [reloadTick, setReloadTick] = useState(0);
  const clientRequestRef = useRef(null);
  const [sessionId, setSessionId] = useState(null);
  const sessionPromiseRef = useRef(null);
  const [setsByExercise, setSetsByExercise] = useState({});
  const [historyRes, setHistoryRes] = useState(null);
  const [sessionStartedAt, setSessionStartedAt] = useState(null);
  const [finishError, setFinishError] = useState(null);
  // Offline abgeschlossen: der Abschluss liegt in der Warteschlange, die Einheit ist zu.
  const [closedSessionId, setClosedSessionId] = useState(null);
  const [readinessHints, setReadinessHints] = useState(null);
  const [lightMode, setLightMode] = useState(false);
  const [lightOffer, setLightOffer] = useState(false);
  const [rpeByExercise, setRpeByExercise] = useState({});
  // Übungs-Tausch nur für diese Session: [{ original_id, exercise }] — Sätze
  // laufen unter der Ersatz-Id, Persistenz in sessions.adaptations_json.replaced.
  const [replaced, setReplaced] = useState([]);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);

  // Vorauswahl: offene Session (<24h) gewinnt, sonst nächster offener Tag der Woche
  useEffect(() => {
    if (!isV2 || slot || !v2View || !recent) return;
    const active = freshActiveSession();
    const picked = pickSlot(v2View, active?.revision_group === v2View.revision_group ? active : null);
    if (picked) {
      setSlot(picked);
      setDayKey(picked.day_key);
    }
  }, [isV2, v2View, recent, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Neuer Tag oder Pause: ohne laufende Session neu wählen, statt an gestern festzuhalten.
  const slotPaused = slot && v2View?.slots.some((s) => s.date === slot.date && s.day_key === slot.day_key && s.status === 'paused');
  const scheduleDayRef = useRef(null);
  useEffect(() => {
    if (!v2View) return;
    const changed = scheduleDayRef.current && scheduleDayRef.current !== v2View.today;
    scheduleDayRef.current = v2View.today;
    if ((changed || slotPaused) && !sessionId) setSlot(null);
  }, [v2View, slotPaused, sessionId]);

  useEffect(() => {
    if (isV2 || dayKey || !plan?.days?.length || !recent) return;
    const active = freshActiveSession();
    if (active && plan.days.some((d) => d.key === active.day_key)) {
      setDayKey(active.day_key);
    } else {
      setDayKey(nextDayKey);
    }
  }, [plan, recent, dayKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dayKey || !plan || (isV2 && (!slot || !v2View))) return;
    let cancelled = false;

    async function load() {
      const active = freshActiveSession();
      const resumed = isV2
        ? active?.scheduled_date === slot.date && active?.day_key === slot.day_key ? active : null
        : active?.day_key === dayKey ? active : null;
      const replacedList = Array.isArray(resumed?.adaptations?.replaced) ? resumed.adaptations.replaced : [];
      // Reise: hinterlegte Alternativen für den Ort sind vorgewählt, der Plan bleibt.
      const travel = isV2 ? v2View.slots.find((s) => s.date === slot.date && s.day_key === slot.day_key)?.travel : null;
      // v2: laufende Session aus ihrem Snapshot (auch offline), sonst Vorschau mit dem Nutzerstand.
      const snapshot = isV2
        ? resumed?.resolved ??
          resolveSession(plan, {
            scheduledDate: slot.date,
            dayKey: slot.day_key,
            mode: 'normal',
            state: { ...v2View.user_state, alternatives: [...new Set([...(v2View.user_state.alternatives ?? []), ...(travel?.alternatives ?? [])])] },
          })
        : null;
      const extraIds = [
        ...replacedList.map((r) => r.exercise?.id),
        ...(snapshot?.exercises ?? []).map((e) => e.id),
      ].filter(Boolean);
      // Historie ist Anreicherung, keine Voraussetzung: offline der letzte
      // bekannte Stand des Tages, sonst ohne Vorbelegung weiter.
      let historyRes = null;
      try {
        historyRes = await api.get(
          `/history?day_key=${encodeURIComponent(dayKey)}${extraIds.length ? `&exercise_ids=${encodeURIComponent(extraIds.join(','))}` : ''}`
        );
        cacheSet(`history:${dayKey}`, historyRes);
      } catch (err) {
        historyRes = isOfflineError(err) ? cacheGet(`history:${dayKey}`) : null;
      }
      // Offline geloggte, noch nicht gesendete Sätze gehören zur Session.
      const queued = resumed ? await getQueuedSets().catch(() => []) : [];
      if (cancelled || (isV2 && !snapshot)) return;
      if (resumed && queued.some((e) => e.operation === 'finish' && e.sessionId === resumed.session_id)) {
        setClosedSessionId(resumed.session_id);
      }
      setHistoryRes(historyRes);

      setSessionId(resumed ? resumed.session_id : null);
      sessionPromiseRef.current = null;

      const resumedByExercise = {};
      for (const log of mergeQueuedSets(resumed?.set_logs, queued, resumed?.session_id)) {
        resumedByExercise[log.exercise_id] = resumedByExercise[log.exercise_id] || [];
        resumedByExercise[log.exercise_id].push(log);
      }

      const light = !isV2 && Boolean(resumed?.adaptations?.light);
      setLightMode(light);
      if (isV2) {
        setV2Snapshot(snapshot);
        setV2Mode(snapshot?.mode ?? 'normal');
        setV2Alternatives(resumed || !travel ? null : [...new Set([...(v2View.user_state.alternatives ?? []), ...travel.alternatives])]);
        setV2Budget(resumed?.adaptations?.budget ?? null);
        setRirByExercise(Object.fromEntries((resumed?.rpe ?? []).map((entry) => [entry.exercise_id, entry.rir])));
        setIntervalProgress(Object.fromEntries((resumed?.interval_progress ?? []).map((p) => [p.exercise_id, p])));
        clientRequestRef.current = null;
      }
      setLightOffer(false);
      setReadinessHints(resumed?.readiness ? readinessAdaptations(resumed.readiness) : null);

      const day = applyReplacements(isV2 ? budgetDay(snapshot, resumed?.adaptations?.budget) : plan.days.find((d) => d.key === dayKey), replacedList);
      const initial = {};
      for (const ex of day.exercises) {
        initial[ex.id] = buildRows(ex, targetSetsFor(historyRes, ex.id), resumedByExercise[ex.id], light);
      }
      setSetsByExercise(initial);
      setReplaced(replacedList);
      setSkipped(Array.isArray(resumed?.adaptations?.skipped) ? resumed.adaptations.skipped : []);
      setRpeByExercise(
        Object.fromEntries((resumed?.rpe ?? []).map((entry) => [entry.exercise_id, entry.rpe]))
      );
      setNote(resumed?.note ?? '');
      setNoteOpen(Boolean(resumed?.note));
      setSessionStartedAt(resumed?.first_set_at ? parseUtc(resumed.first_set_at).getTime() : null);
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [dayKey, plan?.plan_id ?? null, slot?.date, Boolean(v2View), reloadTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy: Session entsteht erst beim ersten Satz-Haken bzw. explizit über „Nochmal starten"
  function ensureSession() {
    if (sessionId) return Promise.resolve(sessionId);
    if (!sessionPromiseRef.current) {
      // v2: Termin + Modus; der Server rechnet den Snapshot neu. Stabile
      // client_request_id, damit ein Retry keine zweite Session anlegt.
      clientRequestRef.current ??= `start-${newEventId()}`;
      const body = isV2
        ? {
            plan_id: plan.plan_id,
            scheduled_date: slot.date,
            day_key: slot.day_key,
            mode: v2Mode,
            client_request_id: clientRequestRef.current,
            alternatives: v2Alternatives ?? v2View?.user_state?.alternatives ?? [],
            ...(v2Budget && { budget: v2Budget.minutes }),
          }
        : { day_key: dayKey };
      sessionPromiseRef.current = api
        .post('/sessions', body)
        .then((res) => {
          setSessionId(res.session_id);
          if (isV2 && res.resolved) {
            setV2Snapshot(res.resolved);
            setV2Budget(res.adaptations?.budget ?? null);
          }
          // Neu laden, damit der Offline-Cache die laufende Session kennt.
          queryClient.invalidateQueries({ queryKey: ['sessions-recent'] });
          return res.session_id;
        })
        .catch((err) => {
          sessionPromiseRef.current = null;
          throw err;
        });
    }
    return sessionPromiseRef.current;
  }

  // Session verworfen: v2 lädt den Termin neu.
  function forgetSession() {
    setSessionId(null);
    setSessionStartedAt(null);
    sessionPromiseRef.current = null;
  }
  const reload = () => setReloadTick((n) => n + 1);

  return {
    dayKey, setDayKey,
    slot, setSlot,
    v2Mode, setV2Mode,
    v2Alternatives, setV2Alternatives,
    v2Snapshot, setV2Snapshot,
    v2Budget, setV2Budget,
    skipped, setSkipped,
    rirByExercise, setRirByExercise,
    intervalProgress, setIntervalProgress,
    sessionId, setSessionId,
    setsByExercise, setSetsByExercise,
    historyRes, setHistoryRes,
    sessionStartedAt, setSessionStartedAt,
    finishError, setFinishError,
    closedSessionId, setClosedSessionId,
    readinessHints, setReadinessHints,
    lightMode, setLightMode,
    lightOffer, setLightOffer,
    rpeByExercise, setRpeByExercise,
    replaced, setReplaced,
    note, setNote,
    noteOpen, setNoteOpen,
    ensureSession, forgetSession, reload,
  };
}
