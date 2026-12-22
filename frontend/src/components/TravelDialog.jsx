import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EQUIPMENT } from 'shared/muscles';
import { BUDGET_STEPS } from 'shared/sessionFit';
import { addDays } from 'shared';
import { api } from '../api.js';
import { formatDayKey, weekdayShort } from '../lib/planV2Progress.js';
import { invalidateSchedule } from '../lib/usePlanSchedule.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

const muted = { margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };
const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const day = (iso) => `${weekdayShort(iso)} ${formatDayKey(iso)}`;
const chips = { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 };

/** Anderer Ort für ausgewählte künftige Termine. Danach gilt der Plan von selbst wieder. */
export default function TravelDialog({ active, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { data } = useQuery({ queryKey: ['locations'], queryFn: () => api.get('/locations'), retry: false });
  const [from, setFrom] = useState(active.today);
  const [to, setTo] = useState(addDays(active.today, 6));
  const [location, setLocation] = useState('hotel');
  const [budget, setBudget] = useState(null);
  const [off, setOff] = useState([]);
  const [equipment, setEquipment] = useState(null);
  const place = data?.locations.find((l) => l.kind === location);
  const tools = equipment ?? place?.equipment ?? [];
  const key = (s) => `${s.date}|${s.day_key}`;
  const inRange = active.slots.filter((s) => s.date >= from && s.date <= to && s.date >= active.today);
  const open = inRange.filter((s) => ['open', 'upcoming'].includes(s.status) && !s.travel);
  const chosen = open.filter((s) => !off.includes(key(s)));
  const paused = inRange.filter((s) => s.status === 'paused');

  const save = useMutation({
    mutationFn: async () => {
      if (equipment) await api.put(`/locations/${location}`, { equipment });
      return api.post('/plan/travel', { from_date: from, to_date: to, location, budget, slots: chosen.map(({ date, day_key }) => ({ date, day_key })) });
    },
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ['locations'] });
      await invalidateSchedule(queryClient);
      showToast('Reise eingetragen');
      onClose();
    },
  });
  const remove = useMutation({ mutationFn: (id) => api.delete(`/plan/travel/${id}`), onSuccess: () => invalidateSchedule(queryClient) });

  return (
    <Dialog open onClose={onClose} title="Unterwegs trainieren">
      <p style={muted}>Betrifft nur die Termine, die du auswählst. Danach gilt dein Plan von selbst wieder.</p>
      {(active.travel ?? []).filter((t) => t.to_date >= active.today).map((t) => (
        <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, fontSize: 15 }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            {data?.locations.find((l) => l.kind === t.location)?.label}, {day(t.from_date)} – {day(t.to_date)}
            <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)' }}>{t.slots.length} {t.slots.length === 1 ? 'Termin' : 'Termine'}</span>
          </span>
          <Button variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate(t.id)}>Löschen</Button>
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginBottom: 14 }}>
        <label><span style={label}>Von</span><input type="date" min={active.today} value={from} onChange={(e) => setFrom(e.target.value)} style={fieldInputStyle} /></label>
        <label><span style={label}>Bis</span><input type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} style={fieldInputStyle} /></label>
      </div>
      <span style={label}>Ort</span>
      <div role="group" aria-label="Ort" style={chips}>
        {(data?.locations ?? []).map((l) => <Chip key={l.kind} active={location === l.kind} onClick={() => { setLocation(l.kind); setEquipment(null); }}>{l.label}</Chip>)}
      </div>
      {location !== 'none' && (
        <>
          <span style={label}>Geräte dort</span>
          <div role="group" aria-label="Geräte" style={chips}>
            {EQUIPMENT.filter((e) => e.key !== 'koerpergewicht').map((e) => (
              <Chip key={e.key} active={tools.includes(e.key)} onClick={() => setEquipment(tools.includes(e.key) ? tools.filter((k) => k !== e.key) : [...tools, e.key])}>{e.label}</Chip>
            ))}
          </div>
        </>
      )}
      <span style={label}>Zeit pro Einheit</span>
      <div role="group" aria-label="Zeitbudget" style={chips}>
        {[null, ...BUDGET_STEPS].map((m) => <Chip key={m ?? 'plan'} active={budget === m} onClick={() => setBudget(m)}>{m == null ? 'Wie geplant' : m === 20 ? '15–20 min' : `${m} min`}</Chip>)}
      </div>
      <span style={label}>Termine</span>
      <div role="group" aria-label="Termine" style={chips}>
        {open.map((s) => (
          <Chip key={key(s)} active={!off.includes(key(s))} onClick={() => setOff((o) => (o.includes(key(s)) ? o.filter((k) => k !== key(s)) : [...o, key(s)]))}>{day(s.date)}</Chip>
        ))}
        {!open.length && <p style={{ ...muted, margin: 0 }}>Keine offenen Termine in diesem Zeitraum.</p>}
      </div>
      {paused.length > 0 && <p style={muted}>{paused.map((s) => day(s.date)).join(', ')}: pausiert, die Pause hat Vorrang.</p>}
      {save.isError && <p role="alert" style={{ ...muted, color: 'var(--danger)' }}>Speichern fehlgeschlagen. Bitte den Zeitraum prüfen.</p>}
      <Button fullWidth disabled={!chosen.length || save.isPending} onClick={() => save.mutate()}>Eintragen</Button>
    </Dialog>
  );
}
