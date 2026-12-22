import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { createSetSync, getQueuedSets } from '../offlineQueue.js';
import { cacheGet, cacheSet, isOfflineError } from './offlineCache.js';

const KEY = ['exercise-notes'];
const same = (a, b) => a.exercise_id === b.exercise_id && a.location === b.location;

/** Notiz in der Liste ersetzen; leer entfernt sie. */
export function mergeNote(notes, next) {
  const rest = notes.filter((n) => !same(n, next));
  return next.note ? [...rest, next] : rest;
}

/** Notiz für den Ort, sonst die allgemeine. */
export function noteFor(notes, exerciseId, location = '') {
  const own = (notes ?? []).filter((n) => n.exercise_id === exerciseId);
  return own.find((n) => n.location === location) ?? own.find((n) => n.location === '') ?? null;
}

// Notizen laufen durch dieselbe Warteschlange wie Sätze: erst dauerhaft lokal, dann senden.
const sync = createSetSync();

async function loadNotes() {
  const { notes } = await api.get('/exercise-notes');
  const queued = await getQueuedSets().catch(() => []);
  return queued.filter((e) => e.operation === 'note').reduce((all, e) => mergeNote(all, e.payload), notes);
}

export function useExerciseNotes(revisionGroup = null) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: loadNotes, retry: false });
  const notes = query.data ?? (isOfflineError(query.error) ? cacheGet('exercise-notes') : null) ?? [];
  useEffect(() => {
    if (query.data) cacheSet('exercise-notes', query.data);
  }, [query.data]);

  function save(exerciseId, text, location = '') {
    const payload = { exercise_id: exerciseId, location, note: text.trim(), revision_group: revisionGroup };
    queryClient.setQueryData(KEY, mergeNote(notes, payload));
    return sync.event('notes', 'note', payload);
  }
  return { notes, save };
}
