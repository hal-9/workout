import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { V2_TIMEZONE, localDateOf, scheduleAt } from 'shared';
import { api } from '../api.js';
import { cacheGet, cacheSet, isOfflineError } from './offlineCache.js';

export const SCHEDULE_KEY = ['plan-schedule'];

const localToday = (schedule) => localDateOf(new Date(), schedule?.active?.timezone ?? V2_TIMEZONE);

/** Alles, was sich ändert, wenn Plan, Pause oder Session wechselt. */
export function invalidateSchedule(queryClient) {
  return Promise.all(
    [SCHEDULE_KEY, ['plan-slots'], ['sessions-recent'], ['sessions-range'], ['progress-summary'], ['week-report'], ['checkpoints']].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey })
    )
  );
}

/** Stand auf „heute“ bringen: ein gecachter Plan von gestern rechnet lokal weiter. */
export function scheduleForToday(schedule, today = localToday(schedule)) {
  if (!schedule?.active || schedule.active.today === today) return schedule;
  return { ...schedule, today, active: scheduleAt(schedule.active, today) };
}

/**
 * Die eine Quelle für v2-Termine in Heute, Kalender und Fortschritt. Ohne Netz
 * der letzte bekannte Stand; wechselt der Tag, wird neu gerechnet und geladen.
 */
export function usePlanSchedule({ enabled = true } = {}) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: SCHEDULE_KEY, queryFn: () => api.get('/plan/schedule'), retry: false, enabled });
  useEffect(() => {
    if (query.data) cacheSet('plan-schedule', query.data);
  }, [query.data]);

  const known = query.data ?? (isOfflineError(query.error) ? cacheGet('plan-schedule') : null);
  const loadedDay = known?.active?.today ?? known?.today;
  useEffect(() => {
    if (!loadedDay) return undefined;
    const check = () => {
      if (document.visibilityState === 'visible' && localToday(known) !== loadedDay) {
        queryClient.invalidateQueries({ queryKey: SCHEDULE_KEY });
      }
    };
    const timer = setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [loadedDay, queryClient]); // eslint-disable-line react-hooks/exhaustive-deps

  return { ...query, schedule: scheduleForToday(known) };
}
