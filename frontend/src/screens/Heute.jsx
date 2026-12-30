import { Suspense, lazy, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { compareExercise } from '../lib/exerciseCompare.js';
import { splitPhases } from '../lib/cooldown.js';
import { bestsByExerciseId } from '../lib/records.js';
import { deloadMessage } from '../lib/progressionView.js';
import ExerciseDetailSheet from '../components/ExerciseDetailSheet.jsx';
import MuscleModal from '../components/MuscleModal.jsx';
import { WEEKDAYS, WEEKDAY_LABELS, todayWeekday } from '../lib/schedule.js';
import { estimateWorkoutSeconds, formatEstimate } from '../lib/workoutEstimate.js';
import { clearWeekOrder, swapWorkout } from '../lib/weekOrder.js';
import { lightenExercise } from '../lib/lightMode.js';
import { isExerciseDone, workoutProgress } from '../lib/workoutRows.js';
import { bodyweightAt, isBandAssisted } from 'shared/bandAssist';
import ExerciseFocus from '../components/ExerciseFocus.jsx';
import { applyReplacements } from '../lib/exerciseSwap.js';
import ElapsedTimer from '../components/ElapsedTimer.jsx';
import RestTimerBar from '../components/RestTimerBar.jsx';
import { sleepContext } from 'shared/recovery';
import { addDays } from 'shared';
import HealthCard from '../components/HealthCard.jsx';
import { useFeatures, useHealthDays } from '../lib/health.js';
import { monthLabel } from '../lib/dates.js';
import PageHeader from '../components/ui/PageHeader.jsx';
import TodayCta from '../components/TodayCta.jsx';
import Button from '../components/ui/Button.jsx';
import Card from '../components/ui/Card.jsx';
import Icon from '../components/ui/Icon.jsx';
import '../styles/heute.css';
import LoadingScreen from '../components/ui/LoadingScreen.jsx';
import { useExerciseFocus } from '../lib/heute/useExerciseFocus.js';
import { useFinishWorkout } from '../lib/heute/useFinishWorkout.js';
import { useSessionAdaptations } from '../lib/heute/useSessionAdaptations.js';
import { useSetLogging } from '../lib/heute/useSetLogging.js';
import { useSetSync } from '../lib/heute/useSetSync.js';
import { useTodayPlan } from '../lib/heute/useTodayPlan.js';
import { useTodaySession } from '../lib/heute/useTodaySession.js';
import { useOnline } from '../lib/useOnline.js';
import { useRestTimer } from '../lib/useRestTimer.js';
import { estimateMinutes } from 'shared/sessionFit';
import { noteFor, useExerciseNotes } from '../lib/exerciseNotes.js';
import { budgetDay, formatDay, formatMinutes, formatSpan, splitV2Phases } from '../lib/planV2Today.js';
import CooldownList from '../components/heute/CooldownList.jsx';
import PendingPlanCard from '../components/heute/PendingPlanCard.jsx';
import PlanJourneyCard from '../components/heute/PlanJourneyCard.jsx';
import SessionNote from '../components/heute/SessionNote.jsx';
import BudgetDialog from '../components/heute/BudgetDialog.jsx';
import SlotDialog from '../components/heute/SlotDialog.jsx';
import ExerciseList from '../components/heute/ExerciseList.jsx';
import WorkoutDialog from '../components/heute/WorkoutDialog.jsx';
import V2Options from '../components/heute/V2Options.jsx';

// Winzige Punkte brauchen einen kleineren Schatten als --shadow-raised.
const DOT_RAISED = '-1px -1px 2px var(--neu-hi), 1px 1px 2px var(--neu-lo)';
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
const NextBlockDialog = lazy(() => import('../components/NextBlockDialog.jsx'));
const WrappedStory = lazy(() => import('../components/WrappedStory.jsx'));
const ProgressionProposals = lazy(() => import('../components/ProgressionProposals.jsx'));

// Schlaf nur als Kontext und nur mit genug eigenen Nächten zum Vergleich.
function ReadinessWithSleep({ today, ...props }) {
  const day = today ?? new Date().toISOString().slice(0, 10);
  const { data } = useHealthDays(addDays(day, -28), day);
  return <ReadinessDialog open {...props} sleep={data ? sleepContext(data.days, day) : null} />;
}

export default function Heute() {
  const queryClient = useQueryClient();
  const today = useTodayPlan();
  const {
    plan, isV2, schedule, v2View, planLoading, planError, refetchPlan,
    doneThisWeek, orderedPlan, nextDayKey, projectionByKey, progress, nextOpenEntry, isRestToday,
  } = today;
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
  const { notes } = useExerciseNotes(v2View?.revision_group ?? null);
  const isOnline = useOnline();
  const features = useFeatures();
  const rest = useRestTimer();

  const setSync = useSetSync();
  const session = useTodaySession(today);
  const {
    dayKey, setDayKey, slot, setSlot, v2Mode, v2Snapshot, v2Budget, skipped, rirByExercise, rpeByExercise, intervalProgress,
    sessionId, setsByExercise, setSetsByExercise, historyRes, sessionStartedAt, finishError, closedSessionId,
    readinessHints, lightMode, lightOffer, setLightOffer, replaced, note, noteOpen, setNoteOpen, ensureSession,
  } = session;
  const [focusExerciseId, setFocusExerciseId] = useExerciseFocus({ plan, session, rest });
  const {
    undoStack, setUndoStack, toggleSet, editSet, handleLogFocusSet, undoLastSet,
    addExtraSet, deleteOpenSet, setRir, toggleRpe, reportInterval, finishInterval,
  } = useSetLogging({ plan, isV2, session, setSync, rest, setFocusExerciseId });
  const {
    swapTarget, setSwapTarget, applySwap, revertSwap, saveSkipped, skipExercise,
    changeV2, previewBudget, confirmBudget, applyLightMode, handleReadiness,
  } = useSessionAdaptations({ plan, isV2, v2View, session, setSync, isOnline, focusExerciseId, setFocusExerciseId });
  const { finishPending, discardConfirm, setDiscardConfirm, completion, discardSession, finishWorkout, updateNote, leaveCompletion } =
    useFinishWorkout({ plan, isV2, session, setSync, rest, setFocusExerciseId, setUndoStack, setSwapTarget });

  // Nur Anzeige: was gerade aufgeklappt ist.
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [proposalsOpen, setProposalsOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [nextBlockOpen, setNextBlockOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [detailExercise, setDetailExercise] = useState(null);
  const [muscleExercise, setMuscleExercise] = useState(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Workout-Tausch: offener Tag rückt in der Wochensequenz nach vorn — Kalender zieht mit.
  function selectWorkout(d) {
    if (!doneThisWeek.has(d.key) && d.key !== dayKey) {
      swapWorkout(plan, d.key, new Set(doneThisWeek.keys()));
    }
    setDayKey(d.key);
    setFocusExerciseId(null);
    setSwitcherOpen(false);
  }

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

  const planDayRaw = isV2 ? budgetDay(v2Snapshot, v2Budget) : plan.days.find((d) => d.key === dayKey);
  const v2Slot = isV2 && slot ? v2View?.week_slots.find((s) => s.date === slot.date && s.day_key === slot.day_key) : null;
  const v2Locked = Boolean(sessionId) && Object.values(setsByExercise).some((rows) => rows.some((r) => r.logged));
  const travel = v2Slot?.travel ?? null;
  const healthToday = v2View?.today ?? schedule?.today ?? null;
  // Session-Tausche zuerst (Ersatz steht an der Stelle des Originals), dann ggf.
  // leichte Version — beides abgeleitet, der Plan selbst bleibt unangetastet.
  const fullDay = applyReplacements(planDayRaw, replaced);
  // Übersprungen heißt: offene Sätze entfallen. Mit Sätzen bleibt die Übung sichtbar.
  const isSkipped = (ex) => skipped.includes(ex.id) && !(setsByExercise[ex.id] ?? []).some((r) => r.logged);
  const skippedExercises = (fullDay?.exercises ?? []).filter(isSkipped);
  const planDay = fullDay && skippedExercises.length ? { ...fullDay, exercises: fullDay.exercises.filter((ex) => !isSkipped(ex)) } : fullDay;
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
    ? v2Budget
      ? formatSpan(estimateMinutes({ full: v2Snapshot.exercises, remaining: day?.exercises ?? [], minutes: v2Snapshot.mode === 'light' ? null : v2Snapshot.day.minutes }))
      : v2Snapshot?.mode === 'short'
        ? '15–20 min'
        : formatMinutes(v2Snapshot?.day.minutes)
    : formatEstimate(estimateWorkoutSeconds(mainExercises, cooldownExercises));
  const completedRows = Object.fromEntries(
    Object.entries(setsByExercise).map(([id, rows]) => [id, rows.filter((r) => r.logged).length])
  );
  const median = isV2 && v2Snapshot ? v2View?.durations?.[`${v2Snapshot.day_key}|${v2Snapshot.mode}`] ?? null : null;
  const remaining = estimateMinutes({
    full: isV2 && v2Snapshot ? v2Snapshot.exercises : day?.exercises ?? [],
    remaining: day?.exercises ?? [],
    completed: completedRows,
    minutes: isV2 && v2Snapshot?.mode !== 'light' ? v2Snapshot?.day.minutes : null,
    median,
  });
  // Termin außerhalb dieser Woche: ansehen ja, starten erst dann.
  const upcomingSlot = isV2 && slot && !v2Slot && !sessionId ? slot : null;
  const isV2RestToday =
    isV2 && !sessionId && v2View?.status === 'running' && !v2View.slots.some((s) => s.date === v2View.today && s.status !== 'paused');
  const nextV2 = isV2 ? v2View?.next_slot : null;
  // Erster Termin nach einer Pause: ruhig wieder einsteigen, die Wahl bleibt offen.
  const returning =
    isV2 && !sessionId && slot
      ? v2View?.pauses.find((p) => p.to_date < v2View.today && !v2View.slots.some((s) => s.status === 'done' && s.date > p.to_date)
          && v2View.slots.some((s) => s.status === 'paused' && s.date >= p.from_date && s.date <= p.to_date))
      : null;
  const cta = buildCta();

  // Ein Zustand, eine Aktion: vor dem Training, laufende Session, alles
  // erledigt, Pausentag. Der Rest der Seite bleibt Kontext.
  function buildCta() {
    if (!day) return null;
    if (upcomingSlot) {
      return { label: `Startet am ${formatDay(upcomingSlot.date)}`, sublabel: 'Diese Woche ist nichts mehr offen', variant: 'secondary', disabled: true, onClick: () => {} };
    }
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
    if ((isRestToday || isV2RestToday) && !sessionId) {
      return {
        label: isV2 ? 'Termin vorziehen' : 'Trotzdem trainieren',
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

      {!isV2 && !sessionId && schedule?.pending && <PendingPlanCard pending={schedule.pending} />}
      {isV2 && !sessionId && v2View?.status === 'running' && <PlanJourneyCard active={v2View} />}
      {isV2 && v2View && v2View.status !== 'running' && (
        <Card style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.15, letterSpacing: '-0.02em' }}>
            {v2View.status === 'before' ? `Start in ${v2View.days_until_start} ${v2View.days_until_start === 1 ? 'Tag' : 'Tagen'}` : 'Plan abgeschlossen'}
          </div>
          <div style={{ marginTop: 6, fontSize: 14, color: 'var(--muted)' }}>
            {v2View.status === 'before'
              ? `${v2View.name} beginnt am ${formatDay(v2View.start_date)}.`
              : `${v2View.name}: ${v2View.slots.filter((s) => s.status === 'done').length} von ${v2View.slots.filter((s) => s.status !== 'paused').length} Terminen erledigt.`}
          </div>
          {v2View.status === 'finished' && !schedule?.pending && features.coaching && (
            <Button onClick={() => setNextBlockOpen(true)} style={{ marginTop: 14 }}>Nächsten Block ansehen</Button>
          )}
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

      {isV2RestToday && (
        <Card style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.15, letterSpacing: '-0.02em' }}>
            {v2View.week_paused ? 'Diese Woche pausiert' : 'Heute kein Termin'}
          </div>
          <div style={{ marginTop: 6, fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
            {nextV2 && `Als Nächstes: ${nextV2.name}, ${formatDay(nextV2.date)}. `}
            Freiwillig: ein Spaziergang oder ein paar Minuten Beweglichkeit.
          </div>
        </Card>
      )}

      {returning && !isV2RestToday && (
        <Card style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 16 }}>Schön, dass du wieder da bist</div>
          <div style={{ marginTop: 4, fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
            Nach der Pause kannst du normal, leicht oder kurz einsteigen. Alles zählt als Termin.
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
          {travel && !sessionId && (
            <p style={{ margin: '10px 0 0', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
              Unterwegs: {travel.label}.
              {travel.missing.length > 0 && ` Ohne passendes Gerät und ohne hinterlegte Alternative: ${travel.missing.map((m) => m.name).join(', ')}. Tausche sie oder überspringe sie.`}
            </p>
          )}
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
          {isV2 && v2Snapshot && !showRestartGate && !upcomingSlot && v2Snapshot.mode !== 'short' && !mainDone && (
            <button
              type="button"
              onClick={() => setBudgetOpen(true)}
              disabled={!isOnline || finishPending}
              className="hx-row"
              style={{ marginTop: 8, minHeight: 44, padding: 0, background: 'none', border: 'none', color: 'var(--text)', fontSize: 14, fontWeight: 500, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}
            >
              {v2Budget ? `Auf ${v2Budget.minutes} min gekürzt · ändern` : 'Weniger Zeit?'}
            </button>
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
          <span>
            {sessionStartedAt && <ElapsedTimer startedAt={sessionStartedAt} variant="minutes" />}
            {remaining.max > 0 && `${sessionStartedAt ? ' · ' : ''}noch ${formatSpan(remaining)}${remaining.source === 'estimate' ? ' (Schätzung)' : ''}`}
          </span>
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

      {!sessionId && progression?.proposals?.length > 0 && (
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

      {lightOffer && !lightMode && !(isV2 && (v2Locked || v2Mode !== 'normal')) && (
      <Card style={{ marginBottom: 12, fontSize: 14 }}>
        <div style={{ marginBottom: 12, lineHeight: 1.45 }}>
            <strong>Heute leichter?</strong>{' '}
          {isV2 ? 'Ein Satz weniger pro Übung und mehr Reserve.' : '−10 % Gewicht, −1 Satz pro Übung.'} Zählt ganz normal.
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

          <ExerciseList
            exercises={mainExercises}
            isV2={isV2}
            mode={v2Snapshot?.mode}
            setsByExercise={setsByExercise}
            prefill={historyRes?.prefill}
            replacedNames={replacedNames}
            intervalProgress={intervalProgress}
            effort={isV2 ? rirByExercise : rpeByExercise}
            disabled={focusDisabled}
            effortDisabled={finishPending || (isV2 ? !sessionId : !isOnline && !sessionId)}
            onOpen={setFocusExerciseId}
            onInterval={reportInterval}
            onIntervalDone={finishInterval}
            onEffort={isV2 ? setRir : toggleRpe}
            onLoad={(id, value) =>
              setSetsByExercise((prev) => ({ ...prev, [id]: prev[id].map((r) => (r.logged ? r : { ...r, load_kg: value })) }))
            }
          />

          {skippedExercises.length > 0 && (
            <div style={{ marginTop: 12, padding: '0 8px', fontSize: 14, color: 'var(--muted)' }}>
              Übersprungen: {skippedExercises.map((ex) => ex.name).join(', ')}
              <button type="button" onClick={() => saveSkipped([])} style={{ minHeight: 44, marginLeft: 8, padding: '0 8px', background: 'none', border: 'none', color: 'var(--text)', fontSize: 14, textDecoration: 'underline', cursor: 'pointer' }}>
                Zurückholen
              </button>
            </div>
          )}

          {cooldownExercises.length > 0 && (
            <CooldownList
              exercises={cooldownExercises}
              setsByExercise={setsByExercise}
              doneCount={cooldownDone}
              ready={mainDone}
              disabled={focusDisabled}
              onToggle={(ex) => toggleSet(ex, 0)}
              onDetail={setDetailExercise}
              onTimer={(ex) => rest.start(ex.target_seconds ?? 30)}
            />
          )}

          <SessionNote open={noteOpen} onOpen={() => setNoteOpen(true)} value={note} onChange={updateNote} />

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

      {!sessionId && healthToday && <HealthCard today={healthToday} />}

      {!sessionId && wrappedLatest?.available && !wrappedLatest.seen && !wrappedOpen && (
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
          note={noteFor(notes, focusExercise.id)?.note ?? null}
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
        <>
          {/* Platz, damit die fixe Leiste am Seitenende nichts verdeckt. */}
          <div aria-hidden="true" style={{ height: 96 }} />
          <RestTimerBar timerState={rest.state} onSkip={rest.skip} onChange={rest.set} />
        </>
      )}

      <SlotDialog
        open={switcherOpen && isV2}
        onClose={() => setSwitcherOpen(false)}
        slots={v2View?.week_slots ?? []}
        selected={slot}
        locked={Boolean(sessionId) || !isOnline}
        onPick={(s) => {
          setSlot({ date: s.date, day_key: s.day_key });
          setDayKey(s.day_key);
          setFocusExerciseId(null);
          setSwitcherOpen(false);
        }}
      />

      {!isV2 && (
        <WorkoutDialog
          open={switcherOpen}
          onClose={() => setSwitcherOpen(false)}
          days={orderedPlan.days}
          selectedKey={dayKey}
          nextDayKey={nextDayKey}
          doneThisWeek={doneThisWeek}
          projectionByKey={projectionByKey}
          isOnline={isOnline}
          onPick={selectWorkout}
          onReset={() => {
            clearWeekOrder();
            setDayKey(null);
            setSwitcherOpen(false);
          }}
        />
      )}

      {nextBlockOpen && (
        <Suspense fallback={null}>
          <NextBlockDialog plan={plan} onClose={() => setNextBlockOpen(false)} />
        </Suspense>
      )}

      {budgetOpen && (
        <BudgetDialog
          open
          onClose={() => setBudgetOpen(false)}
          current={v2Budget?.minutes ?? null}
          running={Boolean(sessionId)}
          preview={previewBudget}
          confirm={confirmBudget}
          onShort={() => {
            setBudgetOpen(false);
            changeV2({ mode: 'short' });
          }}
        />
      )}

      {readinessOpen && (
        <Suspense fallback={null}>
          <ReadinessWithSleep today={healthToday} onClose={() => setReadinessOpen(false)} onSubmit={handleReadiness} />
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
          onSkip={(setsByExercise[swapTarget.id] ?? []).some((r) => r.logged) ? null : () => skipExercise(swapTarget)}
          onClose={() => setSwapTarget(null)}
        />
        </Suspense>
      )}

      {detailExercise && (
        <ExerciseDetailSheet
          exercise={detailExercise}
          best={bests.get(detailExercise.id)}
          revisionGroup={v2View?.revision_group ?? null}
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
            nextLabel={isV2 && nextV2 && nextV2.date !== slot?.date ? `${nextV2.name}, ${formatDay(nextV2.date)}` : null}
            onDone={leaveCompletion}
          />
        </Suspense>
      )}
    </div>
  );
}
