import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DIETS } from 'shared/meals';
import { api } from '../api.js';
import { numberText, parseNumber } from '../lib/health.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from '../components/ui/Button.jsx';
import Card from '../components/ui/Card.jsx';
import Chip from '../components/ui/Chip.jsx';
import Dialog from '../components/ui/Dialog.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import { fieldInputStyle } from '../components/ui/Field.jsx';
import '../styles/heute.css';

const DIET_LABELS = { vegan: 'Vegan', vegetarian: 'Vegetarisch', fish: 'Mit Fisch', meat: 'Mit Fleisch' };
const PREF_LABELS = { vegan: 'Vegan', vegetarian: 'Vegetarisch', fish: 'Auch Fisch', meat: 'Alles' };
const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const muted = { fontSize: 13, lineHeight: 1.45, color: 'var(--muted)' };
const heading = { margin: '24px 0 8px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' };
const list = (text) => text.split(',').map((t) => t.trim()).filter(Boolean);
const nutrition = (m) => [m.portion, m.kcal != null && `${Math.round(m.kcal)} kcal`, m.protein_g != null && `${numberText(m.protein_g)} g Protein`, m.prep_minutes != null && `${m.prep_minutes} min`].filter(Boolean).join(', ');

function MealDialog({ meal, onClose, onDone }) {
  const [form, setForm] = useState({
    name: meal?.name ?? '', portion: meal?.portion ?? '', kcal: numberText(meal?.kcal), protein_g: numberText(meal?.protein_g),
    prep_minutes: numberText(meal?.prep_minutes), diet: meal?.diet ?? null, tags: meal?.tags.join(', ') ?? '',
    contains: meal?.contains?.join(', ') ?? '', free_from: meal?.free_from.join(', ') ?? '',
  });
  const [error, setError] = useState(null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = useMutation({
    mutationFn: (body) => (meal ? api.put(`/meal-favorites/${meal.id}`, body) : api.post('/meal-favorites', body)),
    onSuccess: onDone,
    onError: () => setError('Speichern fehlgeschlagen. Bitte die Angaben prüfen.'),
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/meal-favorites/${meal.id}`), onSuccess: onDone, onError: () => setError('Löschen fehlgeschlagen.') });
  function submit(e) {
    e.preventDefault();
    const numbers = Object.fromEntries(['kcal', 'protein_g', 'prep_minutes'].map((k) => [k, parseNumber(form[k])]));
    if (Object.values(numbers).includes(undefined)) return setError('Bitte nur Zahlen eintragen.');
    save.mutate({ name: form.name, portion: form.portion, ...numbers, diet: form.diet, tags: list(form.tags), contains: form.contains.trim() ? list(form.contains) : null, free_from: list(form.free_from) });
  }
  const text = (key, title, props) => (
    <label key={key} style={{ display: 'block', marginBottom: 14, minWidth: 0 }}><span style={label}>{title}</span><input value={form[key]} onChange={set(key)} style={fieldInputStyle} {...props} /></label>
  );
  return (
    <Dialog open onClose={onClose} title={meal ? 'Mahlzeit bearbeiten' : 'Neue Mahlzeit'}>
      <form onSubmit={submit}>
        {text('name', 'Name', { required: true, maxLength: 120 })}
        {text('portion', 'Portion', { maxLength: 120 })}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: '0 12px' }}>
          {text('kcal', 'kcal', { inputMode: 'decimal' })}
          {text('protein_g', 'Protein (g)', { inputMode: 'decimal' })}
          {text('prep_minutes', 'Minuten', { inputMode: 'numeric' })}
        </div>
        <span style={label}>Ernährungsform</span>
        <div role="group" aria-label="Ernährungsform" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          {DIETS.map((d) => <Chip key={d} active={form.diet === d} onClick={() => setForm((f) => ({ ...f, diet: f.diet === d ? null : d }))}>{DIET_LABELS[d]}</Chip>)}
        </div>
        {text('contains', 'Zutaten, mit Komma getrennt (leer heißt nicht angegeben)')}
        {text('free_from', 'Sicher ohne')}
        {text('tags', 'Stichwörter')}
        {error && <p role="alert" style={{ margin: '0 0 12px', fontSize: 14, color: 'var(--danger)' }}>{error}</p>}
        <Button type="submit" fullWidth disabled={save.isPending}>Speichern</Button>
        {meal && <Button variant="ghost" fullWidth disabled={remove.isPending} onClick={() => remove.mutate()} style={{ marginTop: 8 }}>Löschen</Button>}
      </form>
    </Dialog>
  );
}

function Preferences({ preferences, onSaved }) {
  const { showToast } = useToast();
  const [excluded, setExcluded] = useState(preferences.excluded.join(', '));
  const save = useMutation({
    mutationFn: (change) => api.put('/meal-preferences', { diet: preferences.diet, excluded: list(excluded), ...change }),
    onSuccess: () => { showToast('Gespeichert'); onSaved(); },
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });
  return (
    <Card>
      <span style={label}>Ich esse</span>
      <div role="group" aria-label="Ich esse" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        {DIETS.map((d) => <Chip key={d} active={preferences.diet === d} onClick={() => save.mutate({ diet: preferences.diet === d ? null : d })}>{PREF_LABELS[d]}</Chip>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate({}); }} style={{ display: 'flex', alignItems: 'end', gap: 10 }}>
        <label style={{ flex: 1, minWidth: 0 }}><span style={label}>Nie mit (mit Komma getrennt)</span><input value={excluded} onChange={(e) => setExcluded(e.target.value)} style={fieldInputStyle} /></label>
        <Button type="submit" variant="secondary" disabled={save.isPending}>Sichern</Button>
      </form>
    </Card>
  );
}

/** Eigene Favoriten und Vorschläge. Antippen trägt nichts ein. */
export default function Mahlzeiten() {
  const queryClient = useQueryClient();
  const [minutes, setMinutes] = useState(null);
  const [editing, setEditing] = useState(null);
  const { data, isError } = useQuery({ queryKey: ['meals'], queryFn: () => api.get('/meal-favorites'), retry: false });
  const { data: proposal } = useQuery({
    queryKey: ['meal-suggestions', minutes],
    queryFn: () => api.get(`/meal-suggestions${minutes ? `?minutes=${minutes}` : ''}`),
    retry: false,
  });
  const refresh = () => {
    setEditing(null);
    queryClient.invalidateQueries({ queryKey: ['meals'] });
    queryClient.invalidateQueries({ queryKey: ['meal-suggestions'] });
  };
  const suggestions = proposal?.suggestions ?? [];

  return (
    <div className="wrap">
      <PageHeader title="Mahlzeiten" />
      {isError && <p style={{ color: 'var(--danger)' }}>Mahlzeiten konnten nicht geladen werden.</p>}
      {data?.meals.length > 0 && (
        <>
          <h2 style={{ ...heading, marginTop: 8 }}>Vorschläge</h2>
          <div role="group" aria-label="Zeit" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[null, 10, 20, 40].map((m) => <Chip key={m ?? 'alle'} active={minutes === m} onClick={() => setMinutes(m)}>{m == null ? 'Egal wie lange' : `bis ${m} min`}</Chip>)}
          </div>
          {proposal?.mode === 'favorites' && <p style={{ ...muted, margin: '10px 0 0' }}>Ohne heutige Proteinwerte und eigenes Ziel siehst du einfach passende Favoriten.</p>}
          <ul className="hx-tray">
            {suggestions.map(({ meal, reasons, suitability }) => (
              <li key={meal.id} style={{ padding: '12px 8px' }}>
                <span style={{ display: 'block', fontSize: 15, fontWeight: 600 }}>{meal.name}</span>
                <span style={{ ...muted, display: 'block' }}>{reasons.length ? reasons.join(', ') : nutrition(meal)}</span>
                {suitability === 'unknown' && <span style={{ ...muted, display: 'block', color: 'var(--text)' }}>Nicht geprüft: Zutaten oder Ernährungsform fehlen</span>}
              </li>
            ))}
            {proposal && !suggestions.length && <li style={{ padding: '12px 8px', fontSize: 15 }}>Nichts passt gerade. Probiere mehr Zeit.</li>}
          </ul>
        </>
      )}
      <h2 style={heading}>Favoriten</h2>
      {data && !data.meals.length && <p style={{ ...muted, fontSize: 15 }}>Lege Mahlzeiten an, die du gern isst. Daraus entstehen Vorschläge, die zu Ziel und Zeit passen.</p>}
      {data?.meals.length > 0 && (
        <ul className="hx-tray" style={{ marginBottom: 14 }}>
          {data.meals.map((m) => (
            <li key={m.id}>
              <button type="button" className="hx-row" onClick={() => setEditing(m)} style={{ width: '100%', minHeight: 56, padding: 8, background: 'none', border: 'none', borderRadius: 12, color: 'var(--text)', textAlign: 'left', cursor: 'pointer' }}>
                <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{m.name}</span>
                <span style={{ ...muted, display: 'block' }}>{nutrition(m)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button fullWidth variant="secondary" onClick={() => setEditing({})}>Mahlzeit anlegen</Button>
      <h2 style={heading}>Vorlieben</h2>
      {data && <Preferences key={JSON.stringify(data.preferences)} preferences={data.preferences} onSaved={refresh} />}
      {editing && <MealDialog meal={editing.id ? editing : null} onClose={() => setEditing(null)} onDone={refresh} />}
    </div>
  );
}
