import { useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api.js';
import { mondayStart, parseUtc } from '../dates.js';
import { cacheSet, cachedFallback } from '../offlineCache.js';
import { doneInWeek, projectWeek, weekProgress } from '../schedule.js';
import { usePlanSchedule } from '../usePlanSchedule.js';
import { applyWeekOrder } from '../weekOrder.js';

/** Plan, letzte Sessions und Wochenstand, offline aus dem Cache. */
export function useTodayPlan() {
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
  const cachedPlan = cachedFallback(planQuery, 'plan');
  const cachedRecent = cachedFallback(recentQuery, 'sessions-recent');
  const plan = planQuery.data ?? cachedPlan;
  const recent = recentQuery.data ?? cachedRecent;
  // v2: Termine, Woche und Nutzerstand (Laufstufe, Varianten) kommen vom Server.
  const isV2 = plan?.schema_version === 2;
  const { schedule } = usePlanSchedule();
  const v2View = isV2 ? schedule?.active ?? null : null;
  const planLoading = planQuery.isLoading && !cachedPlan;
  // 404 heißt „noch kein Plan“ (oder nur vorgemerkt), kein Ladefehler.
  const planError = planQuery.isError && !cachedPlan && planQuery.error.status !== 404;
  const refetchPlan = planQuery.refetch;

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

  return {
    plan, recent, isV2, schedule, v2View, planLoading, planError, refetchPlan,
    doneThisWeek, orderedPlan, nextDayKey, projectionByKey, progress, nextOpenEntry, isRestToday, freshActiveSession,
  };
}
