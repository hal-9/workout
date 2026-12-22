import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { QUEUE_FINISHED_EVENT, createSetSync, getQueuedSets, mergeQueuedSets } from '../offlineQueue.js';
import { parseUtc, mondayStart } from '../lib/dates.js';
import { compareExercise } from '../lib/exerciseCompare.js';
import { splitPhases } from '../lib/cooldown.js';
import { bestsByExerciseId } from '../lib/records.js';
import { summarizeSession } from '../lib/completion.js';
import { deloadMessage } from '../lib/progressionView.js';
import ExerciseDetailSheet from '../components/ExerciseDetailSheet.jsx';
import MuscleModal from '../components/MuscleModal.jsx';
import { formatDuration } from 'shared/duration';
import { WEEKDAYS, WEEKDAY_LABELS, doneInWeek, projectWeek, weekProgress, todayWeekday } from '../lib/schedule.js';
import { estimateWorkoutSeconds, formatEstimate } from '../lib/workoutEstimate.js';
import { cacheGet, cacheSet, isOfflineError } from '../lib/offlineCache.js';
import { clearResumeState, loadResumeState, saveResumeState } from '../lib/workoutResume.js';
import { applyWeekOrder, clearWeekOrder, hasWeekOrder, swapWorkout } from '../lib/weekOrder.js';
import { lightenExercise } from '../lib/lightMode.js';
import {
  activeIndex,
  addRow,
  buildRows,
  editRow,
  isExerciseDone,
  missingTargets,
  rebuildOpenRows,
  removeOpenRow,
  rowPayload,
  setLogged,
  workoutProgress,
} from '../lib/workoutRows.js';
import { bodyweightAt, isBandAssisted } from 'shared/bandAssist';
import ExerciseListCard, { buildCardSubline } from '../components/ExerciseListCard.jsx';
import ExerciseFocus from '../components/ExerciseFocus.jsx';
import { applyReplacements, buildReplacement } from '../lib/exerciseSwap.js';
import ElapsedTimer from '../components/ElapsedTimer.jsx';
import RestTimerBar from '../components/RestTimerBar.jsx';
import { readinessAdaptations } from '../lib/readiness.js';
import { monthLabel } from '../lib/dates.js';
import PageHeader from '../components/ui/PageHeader.jsx';
import TodayCta from '../components/TodayCta.jsx';
import Dialog from '../components/ui/Dialog.jsx';
import Button from '../components/ui/Button.jsx';
import Card from '../components/ui/Card.jsx';
import Icon from '../components/ui/Icon.jsx';
import '../styles/heute.css';
import LoadingScreen from '../components/ui/LoadingScreen.jsx';
import { useRestTimer } from '../lib/useRestTimer.js';
import { resolveSession } from 'shared';
import { RIR_VALUES, pickSlot, restAfter, rirLabel, snapshotDay, splitV2Phases, v2RowPayload } from '../lib/planV2Today.js';
import IntervalCard from '../components/IntervalCard.jsx';

const V2_MODE_LABELS = { normal: 'Normal', light: 'Leicht', short: 'Kurz' };
const newEventId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const formatMinutes = (m) => (Array.isArray(m) ? `${m[0]}–${m[1]} min` : m ? `~${m} min` : null);
const formatDay = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });

// Vorgabe fürs Workout aus /history: `targets` (letztes Mal, ggf. mit
// übernommenem Plan-Schritt), ältere Server liefern nur `prefill`.
function targetSetsFor(historyRes, exerciseId) {
  return historyRes?.targets?.[exerciseId] ?? historyRes?.prefill?.[exerciseId];
}

const RPE_VALUES = [6, 7, 8, 9, 10];

// Winzige Punkte brauchen einen kleineren Schatten als --shadow-raised.
const DOT_RAISED = '-1px -1px 2px var(--neu-hi), 1px 1px 2px var(--neu-lo)';
const RAISED_SM = 'var(--shadow-raised)';
const ROUND_ICON_BTN = {
  flexShrink: 0,
  width: 44,
  height: 44,
  borderRadius: '50%',
  border: 'none',
  background: 'var(--bg)',
  color: 'var(--muted)',
  display: 'grid',
  placeItems: 'center',
  cursor: 'pointer',
};

const WEEKDAY_NAMES = {
  mon: 'Montag',
  tue: 'Dienstag',
  wed: 'Mittwoch',
  thu: 'Donnerstag',
  fri: 'Freitag',
  sat: 'Samstag',
  sun: 'Sonntag',
};

function weekdayName(key) {
  return WEEKDAY_NAMES[key] ?? WEEKDAY_LABELS[key];
}

// Overlays laden erst, wenn sie gebraucht werden.
const WorkoutCompleteOverlay = lazy(() => import('../components/WorkoutCompleteOverlay.jsx'));
const ExerciseSwapSheet = lazy(() => import('../components/ExerciseSwapSheet.jsx'));
const ReadinessDialog = lazy(() => import('../components/ReadinessDialog.jsx'));
const WrappedStory = lazy(() => import('../components/WrappedStory.jsx'));
const ProgressionProposals = lazy(() => import('../components/ProgressionProposals.jsx'));

export default function Heute() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const planQuery = useQuery({ queryKey: ['plan'], queryFn: () => api.get('/plan'), retry: false });
  const recentQuery = useQuery({
    queryKey: ['sessions-recent'],
    queryFn: () => api.get('/sessions/recent'),
  });

  useEffect(() => {
    if (planQuery.data) cacheSet('plan', planQuery.data);
  }, [planQuery.data]);
  useEffect(() => {
    if (recentQuery.data) cacheSet('sessions-recent', recentQuery.data);
  }, [recentQuery.data]);

  // Ohne Netz zählt der letzte bekannte Stand — ein 404/500 vom Server nicht.
  const cachedPlan = isOfflineError(planQuery.error) ? cacheGet('plan') : null;
  const cachedRecent = isOfflineError(recentQuery.error) ? cacheGet('sessions-recent') : null;
  const plan = planQuery.data ?? cachedPlan;
  const recent = recentQuery.data ?? cachedRecent;
  // v2: Termine, Woche und Nutzerstand (Laufstufe, Varianten) kommen vom Server.
  const isV2 = plan?.schema_version === 2;
  const scheduleQuery = useQuery({ queryKey: ['plan-schedule'], queryFn: () => api.get('/plan/schedule'), retry: false });
  useEffect(() => {
    if (scheduleQuery.data) cacheSet('plan-schedule', scheduleQuery.data);
  }, [scheduleQuery.data]);
  const schedule = scheduleQuery.data ?? (isOfflineError(scheduleQuery.error) ? cacheGet('plan-schedule') : null);
  const v2View = isV2 ? schedule?.active ?? null : null;
  const planLoading = planQuery.isLoading && !cachedPlan;
  const planError = planQuery.isError && !cachedPlan;
  const refetchPlan = planQuery.refetch;
  // Bestwerte vor dieser Session — für die Rekord-Vorschau in der Übungskarte.
  const { data: stats } = useQuery({ queryKey: ['stats'], queryFn: () => api.get('/stats'), retry: false });
  // Körpergewicht für die effektive Last bei Band-Übungen (Fokus-Ansicht).
  const { data: maxTests } = useQuery({ queryKey: ['max-tests'], queryFn: () => api.get('/max-tests'), retry: false });
  const bodyweightKg = useMemo(
    () => bodyweightAt((maxTests ?? []).filter((t) => t.kind === 'bodyweight'), new Date().toISOString()),
    [maxTests]
  );
  async function saveBodyweight(kg) {
    await api.post('/max-tests', { kind: 'bodyweight', value: kg });
    queryClient.invalidateQueries({ queryKey: ['max-tests'] });
    queryClient.invalidateQueries({ queryKey: ['progress'] });
  }
  const { data: progression } = useQuery({
    queryKey: ['progression-proposals'],
    queryFn: () => api.get('/progression/proposals'),
    retry: false,
  });
  const { data: wrappedLatest } = useQuery({
    queryKey: ['wrapped-latest'],
    queryFn: () => api.get('/wrapped/latest'),
    retry: false,
  });
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [proposalsOpen, setProposalsOpen] = useState(false);

  const [dayKey, setDayKey] = useState(null);
  // v2: gewählter Termin, Modus vor dem Start, Varianten und der Snapshot, aus dem die Rows stammen.
  const [slot, setSlot] = useState(null);
  const [v2Mode, setV2Mode] = useState('normal');
  const [v2Alternatives, setV2Alternatives] = useState(null);
  const [v2Snapshot, setV2Snapshot] = useState(null);
  const [rirByExercise, setRirByExercise] = useState({});
  const [intervalProgress, setIntervalProgress] = useState({});
  const [reloadTick, setReloadTick] = useState(0);
  const clientRequestRef = useRef(null);
  const [sessionId, setSessionId] = useState(null);
  const sessionPromiseRef = useRef(null);
  const [setsByExercise, setSetsByExercise] = useState({});
  const [historyRes, setHistoryRes] = useState(null);
  const [sessionStartedAt, setSessionStartedAt] = useState(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    function goOnline() {
      setIsOnline(true);
    }
    function goOffline() {
      setIsOnline(false);
    }
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);
  const rest = useRestTimer();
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
  const [finishPending, setFinishPending] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const [finishError, setFinishError] = useState(null);
  // Offline abgeschlossen: der Abschluss liegt in der Warteschlange, die Einheit ist zu.
  const [closedSessionId, setClosedSessionId] = useState(null);
  const [undoStack, setUndoStack] = useState([]);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [readinessHints, setReadinessHints] = useState(null);
  const [lightMode, setLightMode] = useState(false);
  const [lightOffer, setLightOffer] = useState(false);
  const [completion, setCompletion] = useState(null);
  const [detailExercise, setDetailExercise] = useState(null);
  const [muscleExercise, setMuscleExercise] = useState(null);
  const [rpeByExercise, setRpeByExercise] = useState({});
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Übungs-Tausch nur für diese Session: [{ original_id, exercise }] — Sätze
  // laufen unter der Ersatz-Id, Persistenz in sessions.adaptations_json.replaced.
  const [replaced, setReplaced] = useState([]);
  const [swapTarget, setSwapTarget] = useState(null);
  // Satz-Änderungen zum Server (oder offline in die Warteschlange). Nach jedem
  // Senden den Offline-Cache der laufenden Session aktuell halten (Kaltstart ohne Netz).
  const setSync = useMemo(
    () =>
      createSetSync({
        // Kein Refetch pro Satz: den Cache der laufenden Session direkt nachziehen,
        // damit ein Wiedereinstieg (Resume) den aktuellen Stand sieht.
        onSent: (entry) =>
          queryClient.setQueryData(['sessions-recent'], (old) => {
            if (!old?.active || old.active.session_id !== entry.sessionId) return old;
            return {
              ...old,
              active: {
                ...old.active,
                first_set_at: old.active.first_set_at ?? new Date().toISOString().slice(0, 19).replace('T', ' '),
                set_logs: mergeQueuedSets(old.active.set_logs, [entry], entry.sessionId),
              },
            };
          }),
      }),
    [queryClient]
  );
  const setsRef = useRef({});
  useEffect(() => {
    setsRef.current = setsByExercise;
  }, [setsByExercise]);
  // Verlassen des Screens speichert ausstehende Satz-Änderungen sofort,
  // statt sie mit dem Timer zu verwerfen.
  // Auch beim Wechsel in den Hintergrund — iOS beendet die App dort ohne Vorwarnung.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') setSync.flush();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      setSync.flush();
    };
  }, [setSync]);
  const replacedExerciseById = new Map(replaced.map((r) => [r.exercise.id, r.exercise]));
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const noteSaveRef = useRef(null);

  // Wochen-Status: jüngste finished Session je day_key innerhalb der lokalen Kalenderwoche (Mo–So)
  const doneThisWeek = useMemo(() => doneInWeek(recent?.sessions, mondayStart()), [recent?.sessions]);
  // Wochen-Reihenfolge ggf. per Workout-Tausch überschrieben (localStorage, nur diese Woche)
  const orderedPlan = plan ? applyWeekOrder(plan) : plan;
  const projection = orderedPlan ? projectWeek(orderedPlan, doneThisWeek) : { days: [], nextKey: null, todayEntry: null, trainedToday: false };
  const nextDayKey = projection.nextKey;
  const projectionByKey = new Map(projection.days.map((e) => [e.key, e]));
  const progress = isV2
    ? { done: v2View?.done_this_week ?? 0, total: v2View?.planned_this_week ?? 0 }
    : plan
      ? weekProgress(plan, doneThisWeek)
      : { done: 0, total: 0 };
  // Pausentag: heute ist kein Workout projiziert, aber es steht noch eines an.
  const nextOpenEntry = projection.days.find((e) => e.projectedIdx != null);
  const isRestToday = !isV2 && !projection.todayEntry && !projection.trainedToday && Boolean(nextOpenEntry);

  // `recent` enthält offline den gecachten Stand — sonst fände ein Kaltstart
  // ohne Netz die laufende Session nie.
  function freshActiveSession() {
    const active = recent?.active;
    if (!active) return null;
    if (Date.now() - parseUtc(active.started_at).getTime() > 24 * 3600 * 1000) return null;
    return active;
  }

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
      // v2: laufende Session aus ihrem Snapshot (auch offline), sonst Vorschau mit dem Nutzerstand.
      const snapshot = isV2
        ? resumed?.resolved ??
          resolveSession(plan, {
            scheduledDate: slot.date,
            dayKey: slot.day_key,
            mode: 'normal',
            state: v2View.user_state,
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
        setV2Alternatives(null);
        setRirByExercise(Object.fromEntries((resumed?.rpe ?? []).map((entry) => [entry.exercise_id, entry.rir])));
        setIntervalProgress(Object.fromEntries((resumed?.interval_progress ?? []).map((p) => [p.exercise_id, p])));
        clientRequestRef.current = null;
      }
      setLightOffer(false);
      setReadinessHints(resumed?.readiness ? readinessAdaptations(resumed.readiness) : null);

      const day = applyReplacements(isV2 ? snapshotDay(snapshot) : plan.days.find((d) => d.key === dayKey), replacedList);
      const initial = {};
      for (const ex of day.exercises) {
        initial[ex.id] = buildRows(ex, targetSetsFor(historyRes, ex.id), resumedByExercise[ex.id], light);
      }
      setSetsByExercise(initial);
      setReplaced(replacedList);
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
          }
        : { day_key: dayKey };
      sessionPromiseRef.current = api
        .post('/sessions', body)
        .then((res) => {
          setSessionId(res.session_id);
          if (isV2 && res.resolved) setV2Snapshot(res.resolved);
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
  }, [focusExerciseId, setsByExercise, plan, lightMode, replaced, v2Snapshot]);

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

  // Laufende Session komplett verwerfen — set_logs bleiben in der DB, zaehlen aber nirgends mehr.
  async function discardSession() {
    if (!sessionId) return;
    try {
      await api.post(`/sessions/${sessionId}/discard`);
    } catch {
      return;
    }
    setDiscardConfirm(false);
    setSessionId(null);
    setSessionStartedAt(null);
    sessionPromiseRef.current = null;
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
      setReloadTick((n) => n + 1);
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

  // Workout-Tausch: offener Tag rückt in der Wochensequenz nach vorn — Kalender zieht mit.
  function selectWorkout(d) {
    if (!doneThisWeek.has(d.key) && d.key !== dayKey) {
      swapWorkout(plan, d.key, new Set(doneThisWeek.keys()));
    }
    setDayKey(d.key);
    setFocusExerciseId(null);
    setSwitcherOpen(false);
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
      if (readiness.energy <= 2 && !lightMode) setLightOffer(true);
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
    setLightOffer(false);
    setSetsByExercise(
      Object.fromEntries(
        snapshot.exercises.map((ex) => [ex.id, buildRows(ex, targetSetsFor(historyRes, ex.id), null, false)])
      )
    );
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
      ['history', 'sessions-recent', 'sessions-range', 'sessions-recap', 'stats', 'progress-summary', 'progression-proposals', 'plan-schedule'].map(
        (key) => queryClient.invalidateQueries({ queryKey: [key] })
      )
    );
  }

  function showCompletion(res) {
    refreshAfterFinish();
    clearTimeout(noteSaveRef.current);
    rest.skip();
    clearResumeState();
    const dayPlan = applyReplacements(isV2 ? snapshotDay(v2Snapshot) : plan?.days?.find((d) => d.key === dayKey), replaced);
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

  function addExtraSet(exercise) {
    setSetsByExercise((prev) => ({ ...prev, [exercise.id]: addRow(exercise, prev[exercise.id]) }));
  }

  // Nur offene Sätze am Ende der Reihe — geloggte nimmt „Rückgängig" zurück.
  function deleteOpenSet(exercise, index) {
    setSetsByExercise((prev) => ({ ...prev, [exercise.id]: removeOpenRow(prev[exercise.id], index) }));
  }

  // Notiz verzögert speichern, damit ein Reload mitten im Training sie behält.
  function updateNote(value) {
    setNote(value);
    clearTimeout(noteSaveRef.current);
    if (!sessionId) return;
    noteSaveRef.current = setTimeout(() => {
      api.post(`/sessions/${sessionId}/note`, { note: value.trim() || null }).catch(() => {});
    }, 800);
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

  if (planLoading) {
    return (
      <div className="wrap">
        <LoadingScreen label="Plan wird geladen…" />
      </div>
    );
  }

  if (planError) {
    return (
      <div className="wrap">
        <PageHeader title="Heute" />
        <p style={{ color: 'var(--danger)' }}>Plan konnte nicht geladen werden.</p>
        <Button onClick={() => refetchPlan()}>Erneut versuchen</Button>
      </div>
    );
  }

  if (!plan) {
    return (
      <div className="wrap">
        <PageHeader title="Heute" />
        {schedule?.pending ? (
          <PendingPlanCard pending={schedule.pending} />
        ) : (
          <p style={{ color: 'var(--muted)' }}>Kein aktiver Plan. Bitte zuerst einen Plan einrichten.</p>
        )}
        <Link
          to="/plan"
          className="btn btn-primary"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            minHeight: 44,
            marginTop: 12,
            padding: '12px 20px',
            borderRadius: 999,
            textDecoration: 'none',
            background: 'var(--m0)',
            fontWeight: 600,
          }}
        >
          <span className="mesh" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          Plan einrichten
        </Link>
      </div>
    );
  }

  const planDayRaw = isV2 ? snapshotDay(v2Snapshot) : plan.days.find((d) => d.key === dayKey);
  const v2Slot = isV2 && slot ? v2View?.week_slots.find((s) => s.date === slot.date && s.day_key === slot.day_key) : null;
  const v2Locked = Boolean(sessionId) && Object.values(setsByExercise).some((rows) => rows.some((r) => r.logged));
  // Session-Tausche zuerst (Ersatz steht an der Stelle des Originals), dann ggf.
  // leichte Version — beides abgeleitet, der Plan selbst bleibt unangetastet.
  const planDay = applyReplacements(planDayRaw, replaced);
  const replacedNames = new Map(
    replaced.map((r) => [r.exercise.id, planDayRaw?.exercises.find((e) => e.id === r.original_id)?.name ?? null])
  );
  // Leichte Version: abgeleitete Übungsobjekte, damit Karten, Fokus-Ansicht und
  // Fortschrittszähler denselben reduzierten Plan sehen.
  const day = planDay && lightMode ? { ...planDay, exercises: planDay.exercises.map(lightenExercise) } : planDay;
  const dayDoneAt = isV2 ? null : dayKey ? doneThisWeek.get(dayKey) : null;
  const showRestartGate = isV2 ? v2Slot?.status === 'done' && !sessionId : Boolean(dayDoneAt) && !sessionId;

  if (closedSessionId && !completion) {
    return (
      <div className="wrap">
        <PageHeader title="Heute" />
        <Card>
          <div role="status">
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, lineHeight: 1.15, letterSpacing: '-0.02em' }}>
              {day?.name ?? 'Workout'} gespeichert
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
              Der Abschluss wartet auf eine Verbindung. Alle Sätze liegen auf diesem Gerät und werden automatisch
              übertragen.
            </p>
          </div>
        </Card>
      </div>
    );
  }

  const { main: mainExercises, cooldown: cooldownExercises } = (isV2 ? splitV2Phases : splitPhases)(day?.exercises ?? []);
  const bests = bestsByExerciseId(stats?.records);
  const deloadHint = deloadMessage(progression?.deload);
  const proposalCount = Math.min(progression?.proposals?.length ?? 0, 2);

  const {
    totalPlannedSets,
    loggedSetCount,
    mainDone,
    cooldownDone,
    doneExerciseCount,
    anyExerciseLogged,
    nextOpenExercise,
  } = workoutProgress(mainExercises, cooldownExercises, setsByExercise);

  const focusDisabled = finishPending || showRestartGate || (!isOnline && !sessionId);
  const focusExercise = focusExerciseId ? mainExercises.find((ex) => ex.id === focusExerciseId) ?? null : null;
  const focusIndex = focusExercise ? mainExercises.findIndex((ex) => ex.id === focusExerciseId) : -1;
  const focusRows = focusExercise ? setsByExercise[focusExercise.id] ?? [] : [];
  const focusCompare = focusExercise
    ? compareExercise(focusExercise, focusRows, historyRes?.prefill?.[focusExercise.id])
    : null;
  const segments = mainExercises.map((ex) => {
    if (isExerciseDone(setsByExercise[ex.id])) return 'done';
    if (ex.id === focusExerciseId) return 'current';
    return 'rest';
  });
  // v2: Planangabe statt Schätzung (Intervalle und Gehphasen kennt die Schätzung nicht).
  const estimateLabel = isV2
    ? v2Snapshot?.mode === 'short'
      ? '15–20 min'
      : formatMinutes(v2Snapshot?.day.minutes)
    : formatEstimate(estimateWorkoutSeconds(mainExercises, cooldownExercises));
  const cta = buildCta();

  // Ein Zustand, eine Aktion: vor dem Training, laufende Session, alles
  // erledigt, Pausentag. Der Rest der Seite bleibt Kontext.
  function buildCta() {
    if (!day) return null;
    if (showRestartGate && isV2) {
      return { label: 'Termin erledigt', sublabel: 'Anderen Termin über den Titel wählen', variant: 'secondary', disabled: true, onClick: () => {} };
    }
    if (showRestartGate) {
      return {
        label: 'Nochmal starten',
        sublabel: `Diese Woche erledigt (${dayDoneAt.toLocaleDateString('de-DE', { weekday: 'short' })})`,
        variant: 'secondary',
        disabled: !isOnline,
        onClick: () => ensureSession().catch(() => {}),
      };
    }
    if (mainDone) {
      return {
        label: finishPending ? 'Wird abgeschlossen…' : 'Workout abschließen',
        sublabel: cooldownExercises.length
          ? `Alle ${totalPlannedSets} Sätze erledigt · Cooldown ${cooldownDone}/${cooldownExercises.length}`
          : `Alle ${totalPlannedSets} Sätze erledigt`,
        variant: 'primary',
        disabled: finishPending || !sessionId,
        onClick: finishWorkout,
      };
    }
    if (sessionId && anyExerciseLogged) {
      return {
        label: `Weiter: ${nextOpenExercise.name}`,
        sublabel: `Satz ${loggedSetCount}/${totalPlannedSets} erledigt`,
        variant: 'primary',
        disabled: focusDisabled,
        onClick: () => setFocusExerciseId(nextOpenExercise.id),
      };
    }
    const exerciseWord = mainExercises.length === 1 ? 'Übung' : 'Übungen';
    const startSublabel = [estimateLabel, `${totalPlannedSets} Sätze`, `${mainExercises.length} ${exerciseWord}`]
      .filter(Boolean)
      .join(' · ');
    if (isRestToday && !sessionId) {
      return {
        label: 'Trotzdem trainieren',
        sublabel: startSublabel,
        variant: 'secondary',
        disabled: focusDisabled || !nextOpenExercise,
        onClick: startWorkout,
      };
    }
    return {
      label: sessionId ? 'Erste Übung öffnen' : 'Workout starten',
      sublabel: startSublabel,
      variant: 'primary',
      disabled: focusDisabled || !nextOpenExercise,
      onClick: startWorkout,
    };
  }

  function startWorkout() {
    if (!nextOpenExercise) return;
    ensureSession().catch(() => {
      /* offline: Sätze landen in der Queue, der Fokus geht trotzdem auf */
    });
    setFocusExerciseId(nextOpenExercise.id);
  }

  const canSwitch = isV2 ? (v2View?.week_slots.length ?? 0) > 1 : orderedPlan.days.length > 1;

  return (
    <div className="wrap">
      <PageHeader
        title="Heute"
        action={
          progress.total > 0 ? (
            <div
              role="img"
              aria-label={`${progress.done} von ${progress.total} Workouts diese Woche erledigt`}
              title="Workouts diese Woche"
              className="neu-raised"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                borderRadius: 999,
                padding: '10px 16px',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ display: 'flex', gap: 5 }} aria-hidden="true">
                {Array.from({ length: progress.total }, (_, i) => {
                  // Zähler, keine Position: Reihenfolge der erledigten Workouts ist egal.
                  const filled = i < progress.done;
                  return (
                    <span
                      key={i}
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: filled ? 'var(--primary)' : 'var(--bg)',
                        boxShadow: filled ? 'none' : DOT_RAISED,
                      }}
                    />
                  );
                })}
              </span>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                {progress.done}/{progress.total}
              </span>
            </div>
          ) : null
        }
      />

      {!isV2 && schedule?.pending && <PendingPlanCard pending={schedule.pending} />}
      {isV2 && v2View && v2View.status !== 'running' && (
        <Card style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.15, letterSpacing: '-0.02em' }}>
            {v2View.status === 'before' ? `Start in ${v2View.days_until_start} ${v2View.days_until_start === 1 ? 'Tag' : 'Tagen'}` : 'Plan abgeschlossen'}
          </div>
          <div style={{ marginTop: 6, fontSize: 14, color: 'var(--muted)' }}>
            {v2View.status === 'before'
              ? `${v2View.name} beginnt am ${formatDay(v2View.start_date)}.`
              : `${v2View.name}: ${v2View.slots.filter((s) => s.status === 'done').length} von ${v2View.slots.length} Terminen erledigt. Neuen Plan unter „Plan" anlegen.`}
          </div>
        </Card>
      )}

      {isRestToday && !sessionId && (
        <Card style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.15, letterSpacing: '-0.02em' }}>Ruhetag</div>
          <div style={{ marginTop: 6, fontSize: 14, color: 'var(--muted)' }}>
            Als Nächstes: {nextOpenEntry.name} am {weekdayName(WEEKDAYS[nextOpenEntry.projectedIdx])}.
          </div>
        </Card>
      )}

      {day && (
        <>
          {/* Titel → Fokus → Tag: Hierarchie über Größe, nicht über Kicker-Labels. */}
          <h2 style={{ margin: '22px 0 0' }}>
            <button
              type="button"
              onClick={canSwitch ? () => setSwitcherOpen(true) : undefined}
              aria-label={canSwitch ? `${day.name}, Workout wechseln` : undefined}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                minHeight: 44,
                background: 'none',
                border: 'none',
                borderRadius: 12,
                padding: 0,
                textAlign: 'left',
                color: 'var(--text)',
                fontFamily: 'var(--font-display)',
                fontWeight: 700,
                fontSize: 34,
                lineHeight: 1.1,
                letterSpacing: '-0.02em',
                cursor: canSwitch ? 'pointer' : 'default',
              }}
            >
              <span>{day.name}</span>
              {canSwitch && <Icon name="chevronDown" size={22} style={{ color: 'var(--muted)' }} />}
            </button>
          </h2>
          {day.focus && <p style={{ margin: '6px 0 0', fontSize: 15, lineHeight: 1.45 }}>{day.focus}</p>}
          <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span style={{ fontSize: 14, color: 'var(--muted)' }}>
              {isV2 && v2Snapshot
                ? [
                    `Woche ${v2Snapshot.week}/${v2Snapshot.weeks}`,
                    slot?.date === v2View?.today ? 'heute' : formatDay(v2Snapshot.scheduled_date),
                    v2Snapshot.mode === 'short' ? '15–20 min' : formatMinutes(v2Snapshot.day.minutes),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : isRestToday && !sessionId
                  ? `Geplant: ${weekdayName(WEEKDAYS[nextOpenEntry.projectedIdx])}`
                  : `Heute, ${weekdayName(todayWeekday())}`}
            </span>
            {plan.music_url && (
              <a
                href={plan.music_url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary"
                style={{
                  flexShrink: 0,
                  background: 'var(--bg)',
                  color: 'var(--text)',
                  borderRadius: 999,
                  padding: '0 14px',
                  minHeight: 44,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 14,
                  fontWeight: 500,
                  textDecoration: 'none',
                }}
              >
                <Icon name="note" size={16} />
                Musik
              </a>
            )}
          </div>
          {isV2 && v2Snapshot && !showRestartGate && (
            <V2Options
              mode={v2Mode}
              locked={v2Locked}
              offline={!isOnline && Boolean(sessionId)}
              exercises={v2Snapshot.exercises}
              plan={plan}
              onChange={changeV2}
            />
          )}
          {(doneExerciseCount > 0 || sessionId) && (
            <div style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center' }}>
              {/* Ein Segment pro Übung, erledigte grün — wie die Leiste im Fokus. */}
              <div
                aria-hidden="true"
                style={{
                  flex: 1,
                  display: 'grid',
                  gridTemplateColumns: `repeat(${Math.max(mainExercises.length, 1)}, 1fr)`,
                  gap: 6,
                  padding: 5,
                  borderRadius: 8,
                  boxShadow: 'var(--shadow-raised)',
                }}
              >
                {mainExercises.map((ex) => {
                  const done = isExerciseDone(setsByExercise[ex.id]);
                  return <span key={ex.id} className={`fx-seg${done ? ' is-done' : ''}`} />;
                })}
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                {doneExerciseCount} von {mainExercises.length} Übungen
              </div>
            </div>
          )}
          {sessionId && !anyExerciseLogged && (
            <div style={{ marginTop: 12, fontSize: 13, color: 'var(--muted)' }}>
              Übung antippen, um Sätze zu loggen
            </div>
          )}
          <TodayCta
            label={cta.label}
            sublabel={cta.sublabel}
            variant={cta.variant}
            disabled={cta.disabled}
            onClick={cta.onClick}
          />
        </>
      )}

      {/* Woche durch: ohne offenen Tag gibt es sonst nur eine leere Seite. */}
      {!day && !isRestToday && progress.total > 0 && (
        <Card style={{ marginTop: 8, marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.15, letterSpacing: '-0.02em' }}>Woche geschafft</div>
          <div style={{ marginTop: 6, fontSize: 14, color: 'var(--muted)' }}>
            Alle {progress.total} Workouts erledigt. Nächste Woche geht es von vorn los.
          </div>
          <Button variant="secondary" onClick={() => setSwitcherOpen(true)} style={{ marginTop: 14, fontSize: 14 }}>
            Workout wählen
          </Button>
        </Card>
      )}

      {sessionId && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            fontSize: 13,
            color: 'var(--muted)',
            margin: '8px 0 4px',
          }}
        >
          {/* Satzzahl steht im CTA-Sublabel — hier bleibt die Laufzeit. */}
          <span>{sessionStartedAt && <ElapsedTimer startedAt={sessionStartedAt} variant="minutes" />}</span>
          <button
            onClick={() => (discardConfirm ? discardSession() : setDiscardConfirm(true))}
            onBlur={() => setDiscardConfirm(false)}
            disabled={!isOnline}
            style={{
              flex: '0 0 auto',
              background: 'none',
              border: 'none',
              padding: '0 4px',
              minHeight: 44,
              fontSize: 13,
              fontWeight: 500,
              color: discardConfirm ? 'var(--danger)' : 'var(--muted)',
              cursor: isOnline ? 'pointer' : 'not-allowed',
            }}
          >
            {discardConfirm ? 'Wirklich verwerfen?' : 'Session verwerfen'}
          </button>
        </div>
      )}

      {progression?.proposals?.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <button
            type="button"
            onClick={() => setProposalsOpen((o) => !o)}
            aria-expanded={proposalsOpen}
            className="hx-row"
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              background: 'none',
              border: 'none',
              borderRadius: 12,
              padding: '0 4px',
              minHeight: 48,
              color: 'var(--text)',
              fontSize: 15,
              fontWeight: 500,
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <Icon name="trend" size={18} style={{ color: 'var(--muted)' }} />
            <span style={{ flex: 1 }}>
              {proposalCount === 1 ? '1 Vorschlag' : `${proposalCount} Vorschläge`} zum Steigern
            </span>
            <Icon
              name="chevronDown"
              size={18}
              style={{ color: 'var(--muted)', transform: proposalsOpen ? 'rotate(180deg)' : undefined }}
            />
          </button>
          {proposalsOpen && (
            <div style={{ marginTop: 10 }}>
              <Suspense fallback={null}>
                <ProgressionProposals proposals={progression.proposals.slice(0, 2)} deload={progression.deload} />
              </Suspense>
            </div>
          )}
        </div>
      )}

      {sessionId && !readinessHints && (
      <Button variant="secondary" onClick={() => setReadinessOpen(true)} style={{ marginBottom: 12, fontSize: 14 }}>
        Tagesform checken
      </Button>
      )}

      {readinessHints && (
      <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
        <span style={{ fontWeight: 600, color: 'var(--text)' }}>Hinweise:</span> {readinessHints.join(' · ')}
      </p>
      )}

      {lightOffer && !lightMode && (
      <Card style={{ marginBottom: 12, fontSize: 14 }}>
        <div style={{ marginBottom: 12, lineHeight: 1.45 }}>
          <strong>Wenig Energie?</strong> Leichte Version: −10 % Gewicht, −1 Satz pro Übung — zählt ganz
          normal.
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => applyLightMode(true)} style={{ fontSize: 14 }}>
            Leicht trainieren
          </Button>
          <Button variant="ghost" onClick={() => setLightOffer(false)} style={{ fontSize: 14, color: 'var(--muted)' }}>
            Nein, normal
          </Button>
        </div>
      </Card>
      )}

      {lightMode && (
      <div
        className="neu-raised"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderRadius: 16,
          padding: '2px 4px 2px 14px',
          marginBottom: 12,
          fontSize: 14,
        }}
      >
        <span>
          <span style={{ fontWeight: 600, color: 'var(--primary)' }}>Leichte Version aktiv</span>
          <span style={{ color: 'var(--muted)' }}> · −10 % Gewicht, −1 Satz</span>
        </span>
        <button
          onClick={() => applyLightMode(false)}
          style={{
            flexShrink: 0,
            background: 'none',
            border: 'none',
            color: 'var(--text)',
            fontSize: 13,
            fontWeight: 500,
            textDecoration: 'underline',
            cursor: 'pointer',
            padding: '0 10px',
            minHeight: 44,
          }}
        >
          Zurücksetzen
        </button>
      </div>
      )}

      {sessionId && undoStack.length > 0 && (
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <Button
          variant="secondary"
          onClick={undoLastSet}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, padding: '0 16px' }}
        >
          <Icon name="undo" size={16} />
          Rückgängig
        </Button>
      </div>
      )}

      {day && (
        <>
          {deloadHint && (
            <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
              <span style={{ fontWeight: 600, color: 'var(--text)' }}>Deload</span> · {deloadHint}
            </p>
          )}

          {/* Eine flache Mulde für die ganze Liste statt einzelner Karten. */}
          <ol className="hx-tray" aria-label="Übungen">
            {mainExercises.map((ex, i) => {
              const rows = setsByExercise[ex.id] || [];
              const allLogged = isExerciseDone(rows);
              const prefillSets = historyRes?.prefill?.[ex.id];
              const compare = compareExercise(ex, rows, prefillSets);
              if (isV2 && ex.interval_stage) {
                return (
                  <li key={`${ex.id}-${v2Snapshot?.mode}`}>
                    <IntervalCard
                      exercise={ex}
                      initial={intervalProgress[ex.id] ?? null}
                      disabled={focusDisabled}
                      onProgress={(progress) => reportInterval(ex, progress)}
                      onFinish={(progress) => finishInterval(ex, progress)}
                    />
                  </li>
                );
              }
              const fromName = replacedNames.get(ex.id);
              const subline = [fromName && `statt ${fromName}`, buildCardSubline(ex, rows, compare)]
                .filter(Boolean)
                .join(' · ');
              return (
                <li key={ex.id}>
                  <ExerciseListCard
                    exercise={ex}
                    index={i + 1}
                    rows={rows}
                    subline={subline}
                    onOpen={() => setFocusExerciseId(ex.id)}
                  />
                  {isV2 && ex.timed?.weight_kg != null && !allLogged && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 8px 12px 36px', fontSize: 13, color: 'var(--muted)' }}>
                      Last je Hand
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        value={rows.find((r) => !r.logged)?.load_kg ?? ex.timed.weight_kg}
                        onChange={(e) =>
                          setSetsByExercise((prev) => ({
                            ...prev,
                            [ex.id]: prev[ex.id].map((r) => (r.logged ? r : { ...r, load_kg: e.target.value })),
                          }))
                        }
                        style={{ width: 64, minHeight: 36, borderRadius: 10, border: 'none', padding: '0 8px', background: 'var(--bg)', boxShadow: 'var(--shadow-inset, inset 1px 1px 3px var(--neu-lo))', color: 'var(--text)', fontSize: 15 }}
                      />
                      kg
                    </label>
                  )}
                  {isV2 && allLogged && ex.rir_target && (
                    <div
                      role="group"
                      aria-label={`Reserve (RIR) für ${ex.name}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px 14px 36px', flexWrap: 'wrap' }}
                    >
                      <span style={{ fontSize: 13, color: 'var(--muted)', marginRight: 4, width: '100%' }}>
                        Wdh. im Tank? {rirLabel(ex.rir_target)}
                      </span>
                      {[...RIR_VALUES, null].map((value) => {
                        const active = ex.id in rirByExercise && rirByExercise[ex.id] === value;
                        return (
                          <button
                            key={value ?? 'unknown'}
                            onClick={() => setRir(ex, value)}
                            disabled={!sessionId || finishPending}
                            aria-pressed={active}
                            aria-label={value == null ? 'Reserve unbekannt' : `Reserve ${value} Wiederholungen`}
                            className="btn"
                            style={{
                              flex: '1 1 0',
                              minWidth: 0,
                              maxWidth: 44,
                              aspectRatio: '1',
                              padding: 0,
                              borderRadius: '50%',
                              border: 'none',
                              background: active ? 'var(--primary)' : 'var(--bg)',
                              boxShadow: RAISED_SM,
                              color: active ? 'var(--on-primary)' : 'var(--text)',
                              fontSize: 14,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {value ?? '?'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {!isV2 && allLogged && (
                    <div
                      role="group"
                      aria-label={`Anstrengung für ${ex.name}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px 14px 36px' }}
                    >
                      <span style={{ fontSize: 13, color: 'var(--muted)', marginRight: 4 }}>Anstrengung</span>
                      {RPE_VALUES.map((value) => {
                        const active = rpeByExercise[ex.id] === value;
                        return (
                          <button
                            key={value}
                            onClick={() => toggleRpe(ex, value)}
                            disabled={!isOnline && !sessionId}
                            aria-pressed={active}
                            aria-label={`Anstrengung ${value} von 10`}
                            className="btn"
                            style={{
                              // Eine Zeile: Kreise schrumpfen mit, statt umzubrechen.
                              flex: '1 1 0',
                              minWidth: 0,
                              maxWidth: 44,
                              aspectRatio: '1',
                              padding: 0,
                              borderRadius: '50%',
                              border: 'none',
                              background: active ? 'var(--primary)' : 'var(--bg)',
                              boxShadow: RAISED_SM,
                              color: active ? 'var(--on-primary)' : 'var(--text)',
                              fontSize: 14,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {value}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {cooldownExercises.length > 0 && (
            <section
              aria-label="Cooldown"
              style={{
                marginTop: 28,
                marginBottom: 12,
                opacity: mainDone ? 1 : 0.55,
                transition: 'opacity 240ms ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, padding: '0 8px' }}>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Cooldown</h3>
                <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                  {cooldownDone} von {cooldownExercises.length}
                </span>
              </div>
              <p style={{ margin: '2px 0 0', padding: '0 8px', fontSize: 13, color: 'var(--muted)' }}>
                {mainDone ? 'Ein Tap pro Dehnung.' : 'Nach dem Hauptteil dran.'}
              </p>

              {/* Name bekommt die volle Breite; Dauer und Hinweis darunter, Steuerung kompakt rechts. */}
              <ul className="hx-tray" style={{ marginTop: 12 }}>
                {cooldownExercises.map((ex) => {
                  const rows = setsByExercise[ex.id] || [];
                  const done = rows.some((r) => r.logged);
                  const meta = [formatDuration(ex.target_seconds), ex.cue].filter(Boolean).join(' · ');
                  return (
                    <li key={ex.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        onClick={() => toggleSet(ex, 0)}
                        disabled={focusDisabled || !rows.length}
                        aria-pressed={done}
                        className="hx-row"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 10,
                          textAlign: 'left',
                          background: 'none',
                          border: 'none',
                          borderRadius: 16,
                          padding: '12px 4px 12px 8px',
                          minHeight: 44,
                          cursor: 'pointer',
                          color: 'var(--text)',
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: '50%',
                            display: 'grid',
                            placeItems: 'center',
                            flexShrink: 0,
                            background: done ? 'var(--primary)' : 'var(--bg)',
                            boxShadow: done ? 'none' : 'var(--shadow-raised)',
                            color: 'var(--on-primary)',
                          }}
                        >
                          {done && <Icon name="check" size={13} style={{ strokeWidth: 2.6 }} />}
                        </span>
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 15, fontWeight: 500, lineHeight: 1.35 }}>{ex.name}</span>
                          {meta && (
                            <span style={{ display: 'block', marginTop: 2, fontSize: 13, lineHeight: 1.4, color: 'var(--muted)' }}>
                              {meta}
                            </span>
                          )}
                        </span>
                      </button>
                      <button
                        onClick={() => setDetailExercise(ex)}
                        aria-label={`Details zu ${ex.name}`}
                        className="btn btn-secondary"
                        style={ROUND_ICON_BTN}
                      >
                        <Icon name="info" size={18} />
                      </button>
                      <button
                        onClick={() => rest.start(ex.target_seconds ?? 30)}
                        aria-label={`Halte-Timer für ${ex.name}`}
                        className="btn btn-secondary"
                        style={ROUND_ICON_BTN}
                      >
                        <Icon name="timer" size={18} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {noteOpen ? (
            <textarea
              value={note}
              onChange={(e) => updateNote(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Notiz zur Session (optional) — z. B. Schlaf, Schmerzen, Tagesform"
              className="neu-raised"
              style={{
                display: 'block',
                width: '100%',
                border: 'none',
                color: 'var(--text)',
                borderRadius: 16,
                padding: '12px 14px',
                fontSize: 15,
                resize: 'vertical',
                marginTop: 20,
                marginBottom: 12,
              }}
            />
          ) : (
            <button
              onClick={() => setNoteOpen(true)}
              className="hx-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                background: 'none',
                border: 'none',
                color: 'var(--muted)',
                borderRadius: 12,
                padding: '0 8px',
                minHeight: 44,
                fontSize: 14,
                fontWeight: 500,
                cursor: 'pointer',
                marginTop: 16,
                marginBottom: 8,
              }}
            >
              <Icon name="plus" size={16} />
              Notiz zur Session
            </button>
          )}

          {sessionId && (
            <Button variant="secondary" onClick={finishWorkout} disabled={finishPending} fullWidth style={{ margin: '6px 0 8px' }}>
              {finishPending ? 'Wird abgeschlossen…' : 'Workout abschließen'}
            </Button>
          )}
          {finishError && (
            <p style={{ textAlign: 'center', color: 'var(--danger)', fontSize: 13, margin: '0 0 8px' }}>
              {finishError}
            </p>
          )}
          {!isOnline && !finishError && (
            <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, margin: '0 0 20px' }}>
              Offline — Sätze werden lokal gespeichert.
            </p>
          )}
        </>
      )}

      {wrappedLatest?.available && !wrappedLatest.seen && !wrappedOpen && (
        <Card style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <span
            aria-hidden="true"
            style={{
              width: 40,
              height: 40,
              borderRadius: '50%',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
              background: 'var(--bg)',
              boxShadow: 'var(--shadow-raised)',
              color: 'var(--primary)',
            }}
          >
            <Icon name="gift" size={20} />
          </span>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.35 }}>
            Dein Rückblick für {monthLabel(wrappedLatest.month)} ist da
          </span>
          <Button variant="secondary" onClick={() => setWrappedOpen(true)} style={{ flexShrink: 0, fontSize: 14, padding: '0 16px' }}>
            Ansehen
          </Button>
        </Card>
      )}

      {focusExercise && focusCompare && (
        <ExerciseFocus
          exercise={focusExercise}
          index={focusIndex}
          total={mainExercises.length}
          rows={focusRows}
          compare={focusCompare}
          segments={segments}
          disabled={focusDisabled}
          elapsedLabel={<ElapsedTimer startedAt={sessionStartedAt} />}
          rest={rest}
          onClose={() => setFocusExerciseId(null)}
          replacedFrom={replacedNames.get(focusExercise.id) ?? null}
          onLogCurrentSet={() => handleLogFocusSet(focusExercise)}
          onRemoveSet={(i) => toggleSet(focusExercise, i)}
          onEditSet={(i, field, change) => editSet(focusExercise, i, field, change)}
          bodyweightKg={isBandAssisted(focusExercise) ? bodyweightKg : null}
          onSaveBodyweight={saveBodyweight}
          onAddExtraSet={() => addExtraSet(focusExercise)}
          onDeleteSet={(index) => deleteOpenSet(focusExercise, index)}
          onSwap={focusDisabled ? null : () => setSwapTarget(focusExercise)}
          onOpenMuscle={() => setMuscleExercise(focusExercise)}
          onOpenDetail={() => setDetailExercise(focusExercise)}
          onNext={() => {
            const next = mainExercises[focusIndex + 1];
            if (next) setFocusExerciseId(next.id);
          }}
          onPrev={() => {
            const prev = mainExercises[focusIndex - 1];
            if (prev) setFocusExerciseId(prev.id);
          }}
        />
      )}

      {rest.active && !focusExercise && (
        <RestTimerBar timerState={rest.state} onSkip={rest.skip} onChange={rest.set} />
      )}

      <Dialog open={switcherOpen && isV2} onClose={() => setSwitcherOpen(false)} title="Termin wählen">
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
          Vorziehen oder nachholen innerhalb dieser Woche. Der Kalender bleibt, wie er ist.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {(v2View?.week_slots ?? []).map((s) => {
            const selected = slot?.date === s.date && slot?.day_key === s.day_key;
            const blocked = (Boolean(sessionId) && !selected) || (!isOnline && !selected);
            return (
              <button
                key={`${s.date}-${s.day_key}`}
                onClick={() => {
                  setSlot({ date: s.date, day_key: s.day_key });
                  setDayKey(s.day_key);
                  setFocusExerciseId(null);
                  setSwitcherOpen(false);
                }}
                disabled={blocked}
                aria-current={selected ? 'true' : undefined}
                className="btn"
                style={{
                  textAlign: 'left',
                  background: 'var(--bg)',
                  border: 'none',
                  boxShadow: selected ? 'var(--shadow-selected)' : RAISED_SM,
                  borderRadius: 16,
                  padding: '12px 14px',
                  minHeight: 44,
                  opacity: blocked ? 0.5 : 1,
                  color: 'var(--text)',
                  cursor: blocked ? 'not-allowed' : 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {s.status === 'done' && <Icon name="check" size={16} style={{ color: 'var(--primary)', strokeWidth: 2.4 }} />}
                  <span style={{ fontWeight: 600, fontSize: 15, color: selected ? 'var(--primary)' : 'var(--text)' }}>{s.name}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{formatDay(s.date)}</span>
                </div>
                <div style={{ marginTop: 4, fontSize: 13, color: 'var(--muted)' }}>
                  {s.status === 'done'
                    ? `Erledigt${s.mode && s.mode !== 'normal' ? ` (${V2_MODE_LABELS[s.mode].toLowerCase()})` : ''}`
                    : s.status === 'active'
                      ? 'Läuft'
                      : [s.focus, formatMinutes(s.minutes)].filter(Boolean).join(' · ')}
                </div>
              </button>
            );
          })}
        </div>
      </Dialog>

      <Dialog open={switcherOpen && !isV2} onClose={() => setSwitcherOpen(false)} title="Workout wechseln">
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
          Ein anderes Workout vorziehen? Die Wochenplanung und der Kalender passen sich an.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {orderedPlan.days.map((d) => {
            const doneAt = doneThisWeek.get(d.key);
            const entry = projectionByKey.get(d.key);
            const isNext = !doneAt && d.key === nextDayKey;
            const selected = d.key === dayKey;
            return (
              <button
                key={d.key}
                onClick={() => selectWorkout(d)}
                disabled={!isOnline && !selected}
                aria-current={selected ? 'true' : undefined}
                className="btn"
                style={{
                  textAlign: 'left',
                  background: 'var(--bg)',
                  border: 'none',
                  // Alle erhaben, gewählt mit Primär-Ring.
                  boxShadow: selected ? 'var(--shadow-selected)' : RAISED_SM,
                  borderRadius: 16,
                  padding: '12px 14px',
                  minHeight: 44,
                  cursor: !isOnline && !selected ? 'not-allowed' : 'pointer',
                  opacity: !isOnline && !selected ? 0.5 : 1,
                  color: 'var(--text)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {doneAt && <Icon name="check" size={16} style={{ color: 'var(--primary)', strokeWidth: 2.4 }} />}
                  <span style={{ fontWeight: 600, fontSize: 15, color: selected ? 'var(--primary)' : 'var(--text)' }}>
                    {d.name}
                  </span>
                  {isNext && (
                    <span
                      style={{
                        marginLeft: 'auto',
                        fontSize: 12,
                        fontWeight: 500,
                        color: 'var(--muted)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Als Nächstes
                    </span>
                  )}
                </div>
                <div style={{ marginTop: 4, fontSize: 13, color: 'var(--muted)' }}>
                  {doneAt
                    ? `Erledigt (${doneAt.toLocaleDateString('de-DE', { weekday: 'short' })})`
                    : entry?.projectedIdx != null
                      ? `Geplant: ${WEEKDAY_LABELS[WEEKDAYS[entry.projectedIdx]]}`
                      : 'Diese Woche nicht mehr'}
                </div>
              </button>
            );
          })}
        </div>
        {hasWeekOrder() && (
          <button
            onClick={() => {
              clearWeekOrder();
              setDayKey(null);
              setSwitcherOpen(false);
            }}
            style={{
              marginTop: 12,
              background: 'none',
              border: 'none',
              padding: 0,
              minHeight: 44,
              fontSize: 13,
              color: 'var(--muted)',
              textDecoration: 'underline',
              cursor: 'pointer',
            }}
          >
            Ursprüngliche Reihenfolge wiederherstellen
          </button>
        )}
      </Dialog>

      {readinessOpen && (
        <Suspense fallback={null}>
          <ReadinessDialog open onClose={() => setReadinessOpen(false)} onSubmit={handleReadiness} />
        </Suspense>
      )}
      {muscleExercise && (
        <MuscleModal exercise={muscleExercise} onClose={() => setMuscleExercise(null)} />
      )}

      {swapTarget && (
        <Suspense fallback={null}>
        <ExerciseSwapSheet
          exercise={swapTarget}
          originalName={replacedNames.get(swapTarget.id) ?? null}
          dayExercises={day?.exercises ?? []}
          loggedCount={(setsByExercise[swapTarget.id] ?? []).filter((r) => r.logged).length}
          onPick={(entry) => applySwap(swapTarget, entry)}
          onRevert={replacedNames.has(swapTarget.id) ? () => revertSwap(swapTarget) : null}
          onClose={() => setSwapTarget(null)}
        />
        </Suspense>
      )}

      {detailExercise && (
        <ExerciseDetailSheet
          exercise={detailExercise}
          best={bests.get(detailExercise.id)}
          onClose={() => setDetailExercise(null)}
        />
      )}

      {wrappedOpen && wrappedLatest?.month && (
        <Suspense fallback={null}>
          <WrappedStory month={wrappedLatest.month} onClose={() => setWrappedOpen(false)} />
        </Suspense>
      )}

      {completion && (
        <Suspense fallback={null}>
          <WorkoutCompleteOverlay
            stats={completion.stats}
            records={completion.records}
            dayName={completion.day_name}
            onDone={leaveCompletion}
          />
        </Suspense>
      )}
    </div>
  );
}

// Vorgemerkter Plan: alter Plan läuft bis zum Start weiter, kein Training vorab.
function PendingPlanCard({ pending }) {
  return (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 16 }}>{pending.name}</div>
      <div style={{ marginTop: 4, fontSize: 14, color: 'var(--muted)' }}>
        Startet am {formatDay(pending.start_date)}
        {pending.days_until_start > 0 ? ` (in ${pending.days_until_start} ${pending.days_until_start === 1 ? 'Tag' : 'Tagen'})` : ''}.
      </div>
    </Card>
  );
}

const CHIP = (active) => ({
  minHeight: 40,
  padding: '0 14px',
  borderRadius: 999,
  border: 'none',
  background: active ? 'var(--primary)' : 'var(--bg)',
  color: active ? 'var(--on-primary)' : 'var(--text)',
  boxShadow: active ? 'none' : 'var(--shadow-raised)',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
});

// Modus und geplante Varianten — nur vor dem ersten Satz änderbar, nie Auto-Start.
function V2Options({ mode, locked, offline, exercises, plan, onChange }) {
  const withAlternative = exercises.filter((e) => e.planned_alternative);
  if (locked) {
    return mode === 'normal' ? null : (
      <div style={{ marginTop: 10, fontSize: 14, color: 'var(--muted)' }}>Modus: {V2_MODE_LABELS[mode]}</div>
    );
  }
  const chosen = withAlternative.filter((e) => e.variant_of).map((e) => e.slot_id);
  return (
    <div style={{ marginTop: 14 }}>
      <div role="group" aria-label="Modus" style={{ display: 'flex', gap: 8 }}>
        {Object.entries(V2_MODE_LABELS).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            disabled={offline}
            onClick={() => mode !== key && onChange({ mode: key })}
            style={CHIP(mode === key)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'light' && (
        <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>−1 Satz, RIR 3–4, ohne harte Intervalle. Zählt als Termin.</div>
      )}
      {mode === 'short' && (
        <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>Kurzprogramm, 15–20 min. Zählt als Termin.</div>
      )}
      {mode !== 'short' &&
        withAlternative.map((e) => {
          const alt = plan.alternatives?.find((a) => a.id === e.planned_alternative);
          const original = plan.days.flatMap((d) => d.exercises).find((x) => x.id === e.slot_id);
          const on = Boolean(e.variant_of);
          return (
            <button
              key={e.slot_id}
              type="button"
              aria-pressed={on}
              disabled={offline}
              onClick={() =>
                onChange({ alternatives: on ? chosen.filter((id) => id !== e.slot_id) : [...chosen, e.slot_id] })
              }
              style={{ ...CHIP(on), marginTop: 10, fontWeight: 500 }}
            >
              {on ? `${e.name} statt ${original?.name ?? 'Original'}` : `Alternative: ${alt?.name ?? e.planned_alternative}`}
            </button>
          );
        })}
    </div>
  );
}
