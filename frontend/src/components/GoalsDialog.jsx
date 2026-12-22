import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GOAL_METRICS } from 'shared/trends';
import { api } from '../api.js';
import { invalidateHealth, numberText, parseNumber } from '../lib/health.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle, fieldSelectStyle } from './ui/Field.jsx';

const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const DIRECTIONS = { increase: 'Mindestens', decrease: 'Höchstens', range: 'Zwischen' };

export function goalText(goal) {
  const unit = GOAL_METRICS[goal.metric].unit;
  const n = numberText;
  if (goal.direction === 'range') return `${n(goal.target_min)}–${n(goal.target_max)} ${unit}`;
  return `${goal.direction === 'increase' ? 'mindestens' : 'höchstens'} ${n(goal.target_min ?? goal.target_max)} ${unit}`;
}

/** Ein Ziel anlegen oder ändern. Eine Änderung gilt ab heute, frühere Wochen behalten das alte. */
export default function GoalsDialog({ goals, current, today, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [metric, setMetric] = useState('protein_g');
  const existing = goals.find((g) => g.metric === metric);
  const [direction, setDirection] = useState(existing?.direction ?? 'increase');
  const [min, setMin] = useState(numberText(existing?.target_min));
  const [max, setMax] = useState(numberText(existing?.target_max));
  const [end, setEnd] = useState(existing?.end_date ?? '');
  const [error, setError] = useState(null);
  const refresh = async () => {
    queryClient.invalidateQueries({ queryKey: ['goals'] });
    await invalidateHealth(queryClient);
  };

  function pick(next) {
    const goal = goals.find((g) => g.metric === next);
    setMetric(next);
    setDirection(goal?.direction ?? 'increase');
    setMin(numberText(goal?.target_min));
    setMax(numberText(goal?.target_max));
    setEnd(goal?.end_date ?? '');
    setError(null);
  }

  const save = useMutation({
    mutationFn: (body) => api.put('/goals', body),
    onSuccess: async () => {
      await refresh();
      showToast('Ziel gespeichert');
      onClose();
    },
    onError: (err) => setError(err.details?.[0]?.message ?? 'Speichern fehlgeschlagen.'),
  });
  const archive = useMutation({
    mutationFn: (id) => api.delete(`/goals/${id}`),
    onSuccess: async () => {
      await refresh();
      showToast('Ziel beendet');
      onClose();
    },
    onError: () => setError('Beenden fehlgeschlagen.'),
  });

  function submit(e) {
    e.preventDefault();
    const low = parseNumber(min);
    const high = parseNumber(max);
    if (low === undefined || high === undefined) return setError('Bitte nur Zahlen eintragen.');
    const known = current[metric];
    save.mutate({
      metric,
      direction,
      target_min: direction === 'decrease' ? null : low,
      target_max: direction === 'increase' ? null : high,
      // Der Ausgangswert bleibt beim Ändern stehen, sonst zählt der letzte bekannte.
      baseline_value: existing?.baseline_value ?? known?.value ?? null,
      baseline_date: existing?.baseline_date ?? known?.date ?? null,
      start_date: today,
      end_date: end || null,
    });
  }

  const unit = GOAL_METRICS[metric].unit;
  return (
    <Dialog open onClose={onClose} title="Persönliches Ziel">
      <form onSubmit={submit} noValidate>
        <label style={{ display: 'block', marginBottom: 14 }}>
          <span style={label}>Messgröße</span>
          <select value={metric} onChange={(e) => pick(e.target.value)} style={fieldSelectStyle}>
            {Object.entries(GOAL_METRICS).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
          </select>
        </label>
        <div role="group" aria-label="Art des Ziels" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          {Object.entries(DIRECTIONS).map(([k, text]) => <Chip key={k} active={direction === k} onClick={() => setDirection(k)}>{text}</Chip>)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 12, marginBottom: 14 }}>
          {direction !== 'decrease' && (
            <label><span style={label}>{direction === 'range' ? 'Von' : 'Ziel'} ({unit})</span>
              <input type="text" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} style={fieldInputStyle} /></label>
          )}
          {direction !== 'increase' && (
            <label><span style={label}>{direction === 'range' ? 'Bis' : 'Ziel'} ({unit})</span>
              <input type="text" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} style={fieldInputStyle} /></label>
          )}
          <label style={{ gridColumn: '1 / -1' }}><span style={label}>Bis wann (freiwillig)</span>
            <input type="date" min={today} value={end} onChange={(e) => setEnd(e.target.value)} style={fieldInputStyle} /></label>
        </div>
        {existing && (
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--muted)' }}>
            Bisher {goalText(existing)}
            {existing.baseline_value != null && `, Ausgangswert ${numberText(existing.baseline_value)} ${unit} am ${formatDayKey(existing.baseline_date, true)}`}. Die Änderung gilt ab heute.
          </p>
        )}
        {error && <p role="alert" style={{ margin: '0 0 12px', fontSize: 14, color: 'var(--danger)' }}>{error}</p>}
        <Button type="submit" fullWidth disabled={save.isPending}>Speichern</Button>
        {existing && <Button variant="ghost" fullWidth disabled={archive.isPending} onClick={() => archive.mutate(existing.id)} style={{ marginTop: 8 }}>Ziel beenden</Button>}
      </form>
    </Dialog>
  );
}
