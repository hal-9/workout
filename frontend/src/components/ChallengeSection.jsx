import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { V2_TIMEZONE, addDays, localDateOf } from 'shared';
import { api } from '../api.js';
import { useFeatures } from '../lib/health.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Card from './ui/Card.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

const KINDS = {
  workouts: { label: 'Workouts zusammen', unit: 'Workouts', target: 40, hint: 'Jedes abgeschlossene Workout zählt.' },
  weeks: { label: 'Wochenkonstanz', unit: 'Wochen', target: 4, hint: 'Eine Woche zählt, wenn alle an mindestens zwei Tagen trainiert haben.' },
  shared_days: { label: 'Gemeinsame Tage', unit: 'Tage', target: 8, hint: 'Ein Tag zählt, wenn alle trainiert haben.' },
};
const label = { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 };
const muted = { margin: 0, fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };

function CreateDialog({ friends, onClose, onDone }) {
  const today = localDateOf(new Date(), V2_TIMEZONE);
  const [form, setForm] = useState({ title: 'Gemeinsam 40', kind: 'workouts', target: '40', from_date: today, to_date: addDays(today, 30) });
  const [invite, setInvite] = useState([]);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const create = useMutation({ mutationFn: () => api.post('/challenges', { ...form, target: Number(form.target), invite }), onSuccess: onDone });
  return (
    <Dialog open onClose={onClose} title="Neue Challenge">
      <form onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <label style={{ display: 'block', marginBottom: 14 }}><span style={label}>Name</span><input required maxLength={80} value={form.title} onChange={set('title')} style={fieldInputStyle} /></label>
        <div role="group" aria-label="Art" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
          {Object.entries(KINDS).map(([k, v]) => <Chip key={k} active={form.kind === k} onClick={() => setForm((f) => ({ ...f, kind: k, target: String(v.target) }))}>{v.label}</Chip>)}
        </div>
        <p style={{ ...muted, marginBottom: 14 }}>{KINDS[form.kind].hint}</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label><span style={label}>Gemeinsames Ziel ({KINDS[form.kind].unit})</span><input type="number" min="1" max="1000" required value={form.target} onChange={set('target')} style={fieldInputStyle} /></label>
          <label><span style={label}>Von</span><input type="date" required value={form.from_date} onChange={set('from_date')} style={fieldInputStyle} /></label>
          <label><span style={label}>Bis</span><input type="date" required min={form.from_date} value={form.to_date} onChange={set('to_date')} style={fieldInputStyle} /></label>
        </div>
        <span style={label}>Einladen</span>
        <div role="group" aria-label="Freunde einladen" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          {friends.map((f) => <Chip key={f.id} active={invite.includes(f.id)} onClick={() => setInvite((l) => (l.includes(f.id) ? l.filter((x) => x !== f.id) : [...l, f.id]))}>{f.name}</Chip>)}
          {!friends.length && <p style={muted}>Noch keine bestätigten Freunde.</p>}
        </div>
        <p style={{ ...muted, marginBottom: 14 }}>Alle sehen nur Namen, die Summe und den eigenen Beitrag. Keine Rangliste, keine Trainingsdetails.</p>
        {create.isError && <p role="alert" style={{ ...muted, color: 'var(--danger)', marginBottom: 12 }}>Anlegen fehlgeschlagen. Bitte die Angaben prüfen.</p>}
        <Button type="submit" fullWidth disabled={create.isPending}>Challenge starten</Button>
      </form>
    </Dialog>
  );
}

export default function ChallengeSection({ friends }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const enabled = useFeatures().challenges === true;
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const { data } = useQuery({ queryKey: ['challenges'], queryFn: () => api.get('/challenges'), retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['challenges'] });
  const act = useMutation({
    mutationFn: ({ id, action }) => api.post(`/challenges/${id}/${action}`),
    onSuccess: () => {
      setConfirming(null);
      refresh();
    },
    onError: () => showToast('Das hat nicht geklappt', 'error'),
  });
  const list = data?.challenges ?? [];
  if (!enabled && !list.length) return null;

  return (
    <section aria-label="Challenges">
      <h2 style={{ margin: '28px 0 12px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>Gemeinsame Challenges</h2>
      {list.map((c) => {
        const unit = KINDS[c.kind].unit;
        const leave = c.is_creator ? 'end' : 'leave';
        return (
          <Card key={c.id}>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{c.title}</h3>
            <p style={{ ...muted, marginTop: 2 }}>
              {formatDayKey(c.from_date)} – {formatDayKey(c.to_date, true)}
              {c.status === 'ended' ? ', beendet' : c.status === 'upcoming' ? ', startet noch' : ''}
            </p>
            {c.membership === 'invited' ? (
              <>
                <p style={{ margin: '10px 0', fontSize: 15 }}>{c.creator} lädt dich ein: gemeinsam {c.target} {unit}.</p>
                <div style={{ display: 'flex', gap: 10 }}>
                  <Button style={{ flex: 1 }} disabled={act.isPending || c.status === 'ended' || !enabled} onClick={() => act.mutate({ id: c.id, action: 'accept' })}>Mitmachen</Button>
                  <Button variant="secondary" style={{ flex: 1 }} disabled={act.isPending} onClick={() => act.mutate({ id: c.id, action: 'leave' })}>Ablehnen</Button>
                </div>
              </>
            ) : (
              <>
                <p style={{ margin: '10px 0 6px', fontSize: 17, fontWeight: 600 }}>{c.progress} von {c.target} {unit}</p>
                <progress max={c.target} value={Math.min(c.progress, c.target)} aria-label={`${c.progress} von ${c.target} ${unit}`} style={{ width: '100%', height: 10, accentColor: 'var(--primary)' }} />
                <p style={{ ...muted, marginTop: 6 }}>{c.members.join(', ')}. Dein Beitrag: {c.own} {c.own === 1 ? 'Workout' : 'Workouts'}.</p>
                {c.status !== 'ended' && (
                  <Button variant={confirming === c.id ? 'danger' : 'ghost'} disabled={act.isPending} style={{ marginTop: 6 }} onClick={() => (confirming === c.id ? act.mutate({ id: c.id, action: leave }) : setConfirming(c.id))}>
                    {confirming === c.id ? (c.is_creator ? 'Für alle beenden' : 'Ja, verlassen und Beiträge entfernen') : c.is_creator ? 'Beenden' : 'Verlassen'}
                  </Button>
                )}
              </>
            )}
          </Card>
        );
      })}
      {enabled && <Button variant="secondary" fullWidth onClick={() => setCreating(true)}>Challenge starten</Button>}
      {creating && <CreateDialog friends={friends} onClose={() => setCreating(false)} onDone={() => { setCreating(false); refresh(); }} />}
    </section>
  );
}
