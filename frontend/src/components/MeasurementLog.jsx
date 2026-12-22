import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import {
  MEASUREMENT_FIELDS,
  formatDayKey,
  latestValues,
  measurementPatch,
  measurementText,
  weightMean7,
} from '../lib/planV2Progress.js';
import { invalidateHealth } from '../lib/health.js';
import { fieldInputStyle } from './ui/Field.jsx';
import Button from './ui/Button.jsx';
import Card from './ui/Card.jsx';
import { useToast } from '../context/ToastContext.jsx';

const muted = { fontSize: 13, color: 'var(--muted)', margin: 0, lineHeight: 1.45 };
const deNum = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
const withUnit = (field, value) => (field.unit && field.key !== 'recovery' ? `${deNum(value)} ${field.unit}` : deNum(value));

function Overview({ measurements, today }) {
  const weight = weightMean7(measurements, today);
  const latest = latestValues(measurements);
  const known = MEASUREMENT_FIELDS.filter((f) => f.key !== 'weight_kg' && latest[f.key]);
  if (!weight.count && !known.length) return null;
  const delta = weight.mean != null && weight.previous != null ? weight.mean - weight.previous : null;
  return (
    <div style={{ marginBottom: 12 }}>
      {weight.count > 0 && (
        <p style={{ margin: '0 0 6px', fontSize: 15, fontWeight: 600 }}>
          Gewicht Ø 7 Tage: {deNum(weight.mean)} kg
          {delta != null && (
            <span style={{ fontWeight: 500, color: 'var(--muted)' }}>
              {' '}
              ({delta > 0 ? '+' : delta < 0 ? '−' : '±'}
              {deNum(Math.abs(delta))} kg zur Vorwoche)
            </span>
          )}
        </p>
      )}
      {known.length > 0 && (
        <p style={muted}>
          {known
            .map((f) => `${f.label} ${withUnit(f, latest[f.key].value)} (${formatDayKey(latest[f.key].local_date)})`)
            .join(' · ')}
        </p>
      )}
    </div>
  );
}

function DayForm({ date, existing }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [texts, setTexts] = useState(() =>
    Object.fromEntries(MEASUREMENT_FIELDS.map((f) => [f.key, measurementText(existing?.[f.key])]))
  );
  const [invalid, setInvalid] = useState([]);

  const save = useMutation({
    mutationFn: (body) => api.put(`/measurements/${date}`, body),
    onSuccess: () => {
      invalidateHealth(queryClient);
      queryClient.invalidateQueries({ queryKey: ['milestones'] });
      showToast('Messwerte gespeichert');
    },
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });

  function submit(event) {
    event.preventDefault();
    const result = measurementPatch(texts, existing);
    setInvalid(result.invalid ?? []);
    if (result.invalid) return;
    if (!Object.keys(result.body).length) return showToast('Keine Änderungen');
    save.mutate(result.body);
  }

  return (
    <form onSubmit={submit} noValidate>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 12px', alignItems: 'end' }}>
        {MEASUREMENT_FIELDS.map((f) => {
          const bad = invalid.includes(f.key);
          return (
            <label key={f.key} style={{ display: 'block', marginBottom: 12, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>
                {f.label}
                {f.unit && ` (${f.unit})`}
              </span>
              <input
                type="text"
                inputMode={f.int ? 'numeric' : 'decimal'}
                value={texts[f.key]}
                placeholder="–"
                aria-invalid={bad || undefined}
                onChange={(e) => setTexts((t) => ({ ...t, [f.key]: e.target.value }))}
                style={{
                  ...fieldInputStyle,
                  boxShadow: bad ? 'inset 0 0 0 1.75px var(--danger)' : fieldInputStyle.boxShadow,
                }}
              />
            </label>
          );
        })}
      </div>
      {invalid.length > 0 && (
        <p role="alert" style={{ ...muted, color: 'var(--danger)', marginBottom: 8 }}>
          Bitte prüfen: {MEASUREMENT_FIELDS.filter((f) => invalid.includes(f.key)).map((f) => f.label).join(', ')}.
          {invalid.includes('recovery') && ' Erholung geht von 1 bis 10.'}
        </p>
      )}
      <Button type="submit" fullWidth disabled={save.isPending}>
        Speichern
      </Button>
    </form>
  );
}

// Freiwilliges Messprotokoll je lokalem Datum. Leeres Feld = nicht gemessen, 0 ist ein Wert.
export default function MeasurementLog({ today, bare = false }) {
  const [date, setDate] = useState(today);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['measurements'],
    queryFn: () => api.get('/measurements'),
    retry: false,
  });
  // Fehlerhafte Altwerte: sichtbar machen, aber aus Überblick und Trend halten.
  const all = data?.measurements ?? [];
  const flawed = all.filter((m) => m.invalid);
  const measurements = all.filter((m) => !m.invalid?.includes('local_date')).map((m) => (m.invalid ? { ...m, ...Object.fromEntries(m.invalid.map((f) => [f, null])) } : m));
  const existing = measurements.find((m) => m.local_date === date) ?? null;

  const body = (
    <>
      <h3 style={{ margin: '0 0 4px', fontSize: 16 }}>Messwerte</h3>
      <p style={{ ...muted, marginBottom: 12 }}>Freiwillig. Leer heißt nicht gemessen — 0 ist ein Wert.</p>
      <Overview measurements={measurements} today={today} />
      {flawed.length > 0 && (
        <p style={{ ...muted, marginBottom: 12 }}>
          Nicht gezählt, bitte prüfen: {flawed.map((m) => m.local_date).join(', ')}.
        </p>
      )}
      <label style={{ display: 'block', marginBottom: 12 }}>
        <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>Datum</span>
        <input
          type="date"
          value={date}
          max={today}
          onChange={(e) => e.target.value && setDate(e.target.value)}
          style={fieldInputStyle}
        />
      </label>
      {isError && <p style={muted}>Messwerte konnten nicht geladen werden.</p>}
      {/* key: Formular neu befüllen, wenn Datum oder geladene Werte wechseln. */}
      {!isLoading && !isError && <DayForm key={`${date}|${JSON.stringify(existing)}`} date={date} existing={existing} />}
    </>
  );
  return bare ? body : <Card>{body}</Card>;
}
