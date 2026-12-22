import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import { MEASUREMENT_FIELDS, formatDayKey, measurementText, parseMeasurementValue } from '../lib/planV2Progress.js';
import { invalidateHealth } from '../lib/health.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

const FIELD = Object.fromEntries(MEASUREMENT_FIELDS.map((f) => [f.key, f]));
const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const muted = { fontSize: 13, lineHeight: 1.45, color: 'var(--muted)' };
const TIME = { passt: 'Passt', knapp: 'Knapp', zu_viel: 'Zu viel' };

/** Freiwillige Tests einer Checkpoint-Woche: Entwurf, Fortsetzen, Auslassen, Abschließen, Korrigieren. */
export default function CheckpointDialog({ checkpoint, today, onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const initial = Object.fromEntries(checkpoint.tests.map((t) => [t.metric, measurementText(t.value)]));
  const [texts, setTexts] = useState(initial);
  const [skipped, setSkipped] = useState(checkpoint.tests.filter((t) => t.skipped).map((t) => t.metric));
  const [date, setDate] = useState(checkpoint.measured_on ?? today);
  const [answers, setAnswers] = useState({ time: null, wellbeing: null, preferences: '', ...checkpoint.answers });
  const [error, setError] = useState(null);

  const save = useMutation({
    mutationFn: (body) => api.put(`/plan/checkpoints/${checkpoint.week}`, body),
    onSuccess: async (res, body) => {
      queryClient.setQueryData(['checkpoints'], res);
      await invalidateHealth(queryClient);
      showToast(body.status === 'draft' ? 'Entwurf gespeichert' : body.status === 'skipped' ? 'Checkpoint ausgelassen' : 'Checkpoint abgeschlossen');
      onClose();
    },
    onError: () => setError('Speichern fehlgeschlagen. Bitte erneut versuchen.'),
  });

  function submit(status) {
    const measurements = {};
    for (const { metric } of checkpoint.tests) {
      const value = parseMeasurementValue(texts[metric], FIELD[metric]);
      if (value === undefined || (metric === 'waist_cm' && value === 0)) return setError(`Bitte prüfen: ${FIELD[metric].label}`);
      if (texts[metric] !== initial[metric]) measurements[metric] = value;
    }
    save.mutate({
      status,
      measured_on: date,
      measurements,
      skipped: skipped.filter((m) => texts[m] === ''),
      answers: { ...answers, preferences: answers.preferences?.trim() || null },
    });
  }

  return (
    <Dialog open onClose={onClose} title={`Checkpoint Woche ${checkpoint.week}`}>
      <p style={{ ...muted, fontSize: 14, margin: '0 0 14px' }}>Alles freiwillig. 0 ist ein gültiger Wert, leer heißt nicht getestet.</p>
      <label style={{ display: 'block', marginBottom: 14 }}>
        <span style={label}>Gemessen am</span>
        <input type="date" max={today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} style={fieldInputStyle} />
      </label>
      {checkpoint.tests.map((t) => {
        const f = FIELD[t.metric];
        const off = skipped.includes(t.metric) && texts[t.metric] === '';
        return (
          <div key={t.metric} style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', alignItems: 'end', gap: 10 }}>
              <label style={{ flex: 1, minWidth: 0 }}>
                <span style={label}>{f.label}{f.unit && ` (${f.unit})`}</span>
                <input type="text" inputMode={f.int ? 'numeric' : 'decimal'} value={texts[t.metric]} placeholder={off ? 'ausgelassen' : '–'} onChange={(e) => setTexts((s) => ({ ...s, [t.metric]: e.target.value }))} style={fieldInputStyle} />
              </label>
              <Chip active={off} onClick={() => setSkipped((s) => (off ? s.filter((m) => m !== t.metric) : [...s, t.metric]))} ariaLabel={`${f.label} auslassen`}>Auslassen</Chip>
            </div>
            {t.compare && (
              <span style={{ ...muted, display: 'block', marginTop: 4 }}>
                {measurementText(t.compare.value)} {f.unit} am {formatDayKey(t.compare.date, true)}
                {t.compare.change != null && t.compare.change !== 0 && ` (${t.compare.change > 0 ? '+' : '−'}${measurementText(Math.abs(t.compare.change))})`}
              </span>
            )}
          </div>
        );
      })}
      <div style={{ marginBottom: 14 }}>
        <span style={label}>Passt die Zeit pro Einheit?</span>
        <div role="group" aria-label="Zeit" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {Object.entries(TIME).map(([k, text]) => <Chip key={k} active={answers.time === k} onClick={() => setAnswers((a) => ({ ...a, time: a.time === k ? null : k }))}>{text}</Chip>)}
        </div>
      </div>
      <div style={{ marginBottom: 14 }}>
        <span style={label}>Wohlbefinden (1 schlecht, 5 sehr gut)</span>
        <div role="group" aria-label="Wohlbefinden" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {[1, 2, 3, 4, 5].map((v) => <Chip key={v} active={answers.wellbeing === v} onClick={() => setAnswers((a) => ({ ...a, wellbeing: a.wellbeing === v ? null : v }))}>{v}</Chip>)}
        </div>
      </div>
      <label style={{ display: 'block', marginBottom: 14 }}>
        <span style={label}>Lieber mehr oder weniger wovon?</span>
        <textarea rows={2} maxLength={500} value={answers.preferences ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, preferences: e.target.value }))} style={{ ...fieldInputStyle, resize: 'vertical' }} />
      </label>
      {error && <p role="alert" style={{ margin: '0 0 12px', fontSize: 14, color: 'var(--danger)' }}>{error}</p>}
      <Button fullWidth disabled={save.isPending} onClick={() => submit('done')}>{checkpoint.status === 'done' ? 'Korrektur speichern' : 'Abschließen'}</Button>
      {checkpoint.status !== 'done' && (
        <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} disabled={save.isPending} onClick={() => submit('draft')}>Entwurf</Button>
          <Button variant="ghost" style={{ flex: 1 }} disabled={save.isPending} onClick={() => submit('skipped')}>Auslassen</Button>
        </div>
      )}
    </Dialog>
  );
}
