import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatDayKey, weekdayShort } from '../lib/planV2Progress.js';
import { invalidateSchedule } from '../lib/usePlanSchedule.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

const muted = { fontSize: 14, lineHeight: 1.45, color: 'var(--muted)', margin: '0 0 12px' };
const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const day = (iso) => `${weekdayShort(iso)} ${formatDayKey(iso)}`;

const ERRORS = {
  'pause overlaps': 'In diesem Zeitraum liegt schon eine Pause.',
  'validation failed': 'Bitte den Zeitraum prüfen — er muss im Plan liegen.',
};

/** Pause eintragen (Vorschau, dann Bestätigung) und bestehende beenden oder löschen. */
export default function PauseDialog({ active, open, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [form, setForm] = useState({ from_date: active.today, to_date: active.today, reason: '' });
  const [preview, setPreview] = useState(null);
  const change = (key) => (e) => {
    setPreview(null);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const submit = useMutation({
    mutationFn: (dry) => api.post('/plan/pauses', { ...form, reason: form.reason.trim() || null, ...(dry && { preview: true }) }),
    onSuccess: async (res) => {
      if (res.preview) return setPreview(res);
      await invalidateSchedule(queryClient);
      showToast('Pause eingetragen');
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: ({ id, early }) => api.delete(`/plan/pauses/${id}${early ? '?end_early=1' : ''}`),
    onSuccess: async (_res, { early }) => {
      await invalidateSchedule(queryClient);
      showToast(early ? 'Pause beendet' : 'Pause gelöscht');
    },
    onError: () => showToast('Ändern fehlgeschlagen', 'error'),
  });

  return (
    <Dialog open={open} onClose={onClose} title="Pause">
      <p style={muted}>
        Krank, unterwegs oder einfach Ruhe: Offene Termine im Zeitraum zählen nicht mehr. Das Enddatum des Plans bleibt.
      </p>
      {active.pauses.map((p) => {
        const running = p.from_date < active.today && active.today <= p.to_date;
        return (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, fontSize: 15 }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {day(p.from_date)} – {day(p.to_date)}
              {p.reason && <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)' }}>{p.reason}</span>}
            </span>
            <Button variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate({ id: p.id, early: running })}>
              {running ? 'Ab heute beenden' : 'Löschen'}
            </Button>
          </div>
        );
      })}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate(!preview);
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label>
            <span style={label}>Von</span>
            <input type="date" required value={form.from_date} min={active.start_date} max={active.end_date} onChange={change('from_date')} style={fieldInputStyle} />
          </label>
          <label>
            <span style={label}>Bis einschließlich</span>
            <input type="date" required value={form.to_date} min={form.from_date} onChange={change('to_date')} style={fieldInputStyle} />
          </label>
        </div>
        <label style={{ display: 'block', marginBottom: 12 }}>
          <span style={label}>Grund (freiwillig, nur für dich)</span>
          <input type="text" maxLength={200} value={form.reason} onChange={change('reason')} style={fieldInputStyle} />
        </label>
        {preview && (
          <div role="status" style={{ ...muted, color: 'var(--text)' }}>
            {preview.affected.length === 0
              ? 'Kein offener Termin betroffen.'
              : `Pausiert: ${preview.affected.map((s) => day(s.date)).join(', ')}.`}
            {preview.protected.length > 0 && ` Bleibt gezählt: ${preview.protected.map((s) => day(s.date)).join(', ')}.`}
            {preview.next_slot && ` Danach weiter mit ${preview.next_slot.name} am ${day(preview.next_slot.date)}.`}
          </div>
        )}
        {submit.isError && (
          <p role="alert" style={{ ...muted, color: 'var(--danger)' }}>
            {ERRORS[submit.error.message] ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.'}
          </p>
        )}
        <Button type="submit" fullWidth disabled={submit.isPending}>
          {preview ? 'Pause bestätigen' : 'Vorschau'}
        </Button>
      </form>
    </Dialog>
  );
}
