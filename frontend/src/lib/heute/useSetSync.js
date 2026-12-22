import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createSetSync, mergeQueuedSets } from '../../offlineQueue.js';

// Satz-Änderungen zum Server (oder offline in die Warteschlange). Nach jedem
// Senden den Offline-Cache der laufenden Session aktuell halten (Kaltstart ohne Netz).
export function useSetSync() {
  const queryClient = useQueryClient();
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

  return setSync;
}
