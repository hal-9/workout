import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { EQUIPMENT, EQUIPMENT_KEYS } from 'shared/muscles';
import { api } from '../api.js';
import { saveDraft } from '../lib/planDraft.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import { WEEKDAYS, WEEKDAY_LABELS } from '../lib/schedule.js';
import { invalidateSchedule } from '../lib/usePlanSchedule.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldSelectStyle } from './ui/Field.jsx';

const heading = { margin: '18px 0 8px', fontSize: 15, fontWeight: 600 };
const muted = { margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };

/** Folgeblock: Entwurf ansehen, übernehmen, bearbeiten oder später entscheiden. */
export default function NextBlockDialog({ plan, onClose }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [days, setDays] = useState(Object.fromEntries(plan.days.map((d) => [d.key, d.weekday])));
  const [equipment, setEquipment] = useState(EQUIPMENT_KEYS);
  const [result, setResult] = useState(null);
  const update = (fn) => (value) => {
    setResult(null);
    fn(value);
  };
  const taken = Object.values(days).filter(Boolean);
  const clash = new Set(taken).size !== taken.length;

  const draft = useMutation({ mutationFn: () => api.post('/plan/next-block', { days, equipment }), onSuccess: setResult });
  const apply = useMutation({
    mutationFn: () => api.post('/plan', result.draft),
    onSuccess: async () => {
      await Promise.all([invalidateSchedule(queryClient), queryClient.invalidateQueries({ queryKey: ['plan'] })]);
      showToast(`Vorgemerkt ab ${formatDayKey(result.draft.start_date)}`);
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title="Nächster Block">
      <p style={muted}>Ein Entwurf aus deinen Ergebnissen. Nichts ändert sich, bis du ihn übernimmst.</p>
      <h3 style={{ ...heading, marginTop: 0 }}>Trainingstage</h3>
      {plan.days.map((d) => (
        <label key={d.key} style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, fontSize: 15 }}>
          <span style={{ flex: 1, minWidth: 0 }}>{d.name}</span>
          <select value={days[d.key] ?? ''} onChange={(e) => update(setDays)({ ...days, [d.key]: e.target.value || null })} style={{ ...fieldSelectStyle, width: 116, flexShrink: 0 }}>
            {WEEKDAYS.map((w) => <option key={w} value={w}>{WEEKDAY_LABELS[w]}</option>)}
            <option value="">entfällt</option>
          </select>
        </label>
      ))}
      {clash && <p role="alert" style={{ ...muted, color: 'var(--danger)' }}>Zwei Einheiten liegen auf demselben Tag.</p>}
      <h3 style={heading}>Verfügbare Geräte</h3>
      <div role="group" aria-label="Geräte" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        {EQUIPMENT.map((e) => (
          <Chip key={e.key} active={equipment.includes(e.key)} onClick={() => update(setEquipment)(equipment.includes(e.key) ? equipment.filter((k) => k !== e.key) : [...equipment, e.key])}>{e.label}</Chip>
        ))}
      </div>
      {!result && (
        <Button fullWidth disabled={clash || !taken.length || draft.isPending} onClick={() => draft.mutate()}>Entwurf ansehen</Button>
      )}
      {(draft.isError || apply.isError) && (
        <p role="alert" style={{ ...muted, margin: '12px 0', color: 'var(--danger)' }}>
          {apply.error?.data?.pending ? `„${apply.error.data.pending.name}“ ist schon vorgemerkt. Lösche die Vormerkung zuerst unter „Plan“.` : 'Das hat nicht geklappt. Dein Plan ist unverändert.'}
        </p>
      )}
      {result && (
        <div role="status">
          <h3 style={heading}>{result.draft.name}, ab {formatDayKey(result.draft.start_date, true)}</h3>
          {result.changes.length === 0 && <p style={muted}>Keine Änderungen gegenüber dem letzten Block.</p>}
          <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {result.changes.map((c) => (
              <li key={c.text} style={{ marginBottom: 10, fontSize: 15, lineHeight: 1.4 }}>
                {c.text}
                <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)' }}>{c.reason}</span>
              </li>
            ))}
          </ul>
          {result.open.length > 0 && (
            <>
              <h3 style={heading}>Noch offen</h3>
              {result.open.map((t) => <p key={t} style={{ ...muted, marginBottom: 8 }}>{t}</p>)}
            </>
          )}
          {result.preferences && <p style={muted}>Dein Wunsch vom Checkpoint: {result.preferences}</p>}
          <Button fullWidth disabled={!result.valid || apply.isPending} onClick={() => apply.mutate()} style={{ marginTop: 8 }}>Übernehmen</Button>
          <Button variant="secondary" fullWidth style={{ marginTop: 10 }} onClick={() => { saveDraft(result.draft); navigate('/plan?entwurf=1'); }}>Zuerst bearbeiten</Button>
          <Button variant="ghost" fullWidth style={{ marginTop: 6 }} onClick={onClose}>Später entscheiden</Button>
        </div>
      )}
    </Dialog>
  );
}
