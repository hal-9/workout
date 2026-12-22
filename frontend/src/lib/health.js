import { useQuery } from '@tanstack/react-query';
import { HEALTH_METRICS } from 'shared/healthMetrics';
import { api } from '../api.js';

export const SOURCE_LABELS = { manual: 'selbst eingetragen', apple_health: 'Apple Health' };

const deNumber = (v, digits = 0) => v.toLocaleString('de-DE', { maximumFractionDigits: digits });

/** Wert mit Einheit; Schlaf als Stunden und Minuten. Ohne Wert „Keine Daten“ — 0 ist ein Wert. */
export function formatMetric(metric, value) {
  if (value == null) return 'Keine Daten';
  if (metric === 'sleep_min') return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')} h`;
  if (metric === 'steps') return deNumber(value);
  return `${deNumber(value, HEALTH_METRICS[metric].group === 'body' ? 1 : 0)} ${HEALTH_METRICS[metric].unit}`;
}

/** Eingabe → Zahl, leer → null, ungültig → undefined. */
export function parseNumber(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') return null;
  return /^\d+([.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : undefined;
}
export const numberText = (value) => (value == null ? '' : String(value).replace('.', ','));

export function useHealthDays(from, to, options = {}) {
  return useQuery({
    queryKey: ['health-days', from, to],
    queryFn: () => api.get(`/health/days?from=${from}&to=${to}`),
    retry: false,
    ...options,
  });
}

/** Alles, was aus Tageswerten berechnet wird. */
export function invalidateHealth(queryClient) {
  return Promise.all(
    [['health-days'], ['week-report'], ['coach-week'], ['trends'], ['measurements'], ['meal-suggestions']].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey })
    )
  );
}

export function useFeatures() {
  const { data } = useQuery({ queryKey: ['features'], queryFn: () => api.get('/features'), staleTime: Infinity, retry: false });
  return data ?? {};
}
