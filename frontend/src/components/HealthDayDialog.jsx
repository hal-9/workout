import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { HEALTH_METRICS, NUTRITION_KEYS } from 'shared/healthMetrics';
import { api } from '../api.js';
import { formatDayKey, weekdayShort } from '../lib/planV2Progress.js';
import { SOURCE_LABELS, formatMetric, invalidateHealth, numberText, parseNumber } from '../lib/health.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

const FIELDS = [...NUTRITION_KEYS, 'sleep_min', 'steps'];
const manualText = (entry) => (entry?.source === 'manual' ? numberText(entry.value) : '');
const hint = { fontSize: 12, color: 'var(--muted)', marginTop: 4, display: 'block' };

/** Tageswerte ergänzen oder korrigieren. Leeren holt einen importierten Wert zurück. */
export default function HealthDayDialog({ day, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const initial = Object.fromEntries(FIELDS.map((k) => [k, manualText(day.metrics[k])]));
  const [texts, setTexts] = useState(initial);
  const [complete, setComplete] = useState(day.nutrition.status === 'complete');
  const [error, setError] = useState(null);

  const save = useMutation({
    mutationFn: async ({ values, steps }) => {
      const status = complete ? 'complete' : day.nutrition.status === 'complete' ? 'partial' : undefined;
      await api.put(`/health/days/${day.local_date}`, { values, ...(status && { nutrition_status: status }) });
      if (steps !== undefined) await api.put(`/measurements/${day.local_date}`, { steps });
    },
    onSuccess: async () => {
      await invalidateHealth(queryClient);
      showToast('Tageswerte gespeichert');
      onClose();
    },
    onError: (err) => setError(err.status === 422 ? 'Ein Wert liegt außerhalb des möglichen Bereichs.' : 'Speichern fehlgeschlagen. Bitte erneut versuchen.'),
  });

  function submit(e) {
    e.preventDefault();
    const changed = FIELDS.filter((k) => texts[k] !== initial[k]).map((k) => [k, parseNumber(texts[k])]);
    if (changed.some(([, v]) => v === undefined)) return setError('Bitte nur Zahlen eintragen.');
    const { steps, ...values } = Object.fromEntries(changed);
    save.mutate({ values, steps });
  }

  return (
    <Dialog open onClose={onClose} title={`${weekdayShort(day.local_date)} ${formatDayKey(day.local_date)}`}>
      <form onSubmit={submit} noValidate>
        <p style={{ margin: '0 0 14px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' }}>
          Freiwillig. Eigene Werte gehen vor; ein leeres Feld zeigt wieder den importierten Wert.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12 }}>
          {FIELDS.map((k) => {
            const entry = day.metrics[k];
            const imported = entry?.source === 'manual' ? entry.imported : entry;
            return (
              <label key={k} style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>
                  {HEALTH_METRICS[k].label}
                  {k !== 'steps' && ` (${HEALTH_METRICS[k].unit})`}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={texts[k]}
                  placeholder="–"
                  onChange={(e) => setTexts((t) => ({ ...t, [k]: e.target.value }))}
                  style={fieldInputStyle}
                />
                {imported && <span style={hint}>{SOURCE_LABELS[imported.source]}: {formatMetric(k, imported.value)}</span>}
              </label>
            );
          })}
        </div>
        <div style={{ marginTop: 16 }}>
          <Chip active={complete} onClick={() => setComplete((c) => !c)}>
            {complete ? 'Ernährung ist vollständig' : 'Als vollständig markieren'}
          </Chip>
          <span style={hint}>Nur vollständige Tage zählen in Durchschnitte und Ziele.</span>
        </div>
        {error && <p role="alert" style={{ margin: '12px 0 0', fontSize: 14, color: 'var(--danger)' }}>{error}</p>}
        <Button type="submit" fullWidth disabled={save.isPending} style={{ marginTop: 16 }}>Speichern</Button>
      </form>
    </Dialog>
  );
}
