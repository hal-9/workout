import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HEALTH_METRICS, HEALTH_METRIC_KEYS } from 'shared/healthMetrics';
import { api } from '../api.js';
import { invalidateHealth, useFeatures } from '../lib/health.js';
import { useToast } from '../context/ToastContext.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import Dialog from './ui/Dialog.jsx';

const muted = { margin: '0 0 12px', fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };
const heading = { margin: '22px 0 6px', fontSize: 17, fontWeight: 600 };

const CONSENTS = [
  ['session_ai', 'KI-Auswertung nach dem Workout', 'Übungen, Sätze und Rekorde gehen an Google Gemini.'],
  ['session_notes', 'Session-Notizen mitschicken', 'Dein Freitext geht mit an die Auswertung.'],
  ['health_context', 'Gesundheitskontext mitschicken', 'Tagesform und Körpergewicht in der Auswertung, Kategorien wie „Proteinziel“ im Wochentext.'],
  ['weekly_ai', 'Wochentext mit KI einleiten', 'Nur Kürzel ohne Werte. Alle Zahlen kommen aus der App.'],
];

function Toggle({ on, label, detail, onChange, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="hx-row"
      style={{ width: '100%', display: 'flex', gap: 12, alignItems: 'center', minHeight: 56, padding: '8px 0', background: 'none', border: 'none', color: 'var(--text)', textAlign: 'left', cursor: 'pointer' }}
    >
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{label}</span>
        <span style={{ display: 'block', fontSize: 13, lineHeight: 1.4, color: 'var(--muted)' }}>{detail}</span>
      </span>
      <span style={{ fontSize: 14, fontWeight: 600, color: on ? 'var(--primary)' : 'var(--muted)' }}>{on ? 'An' : 'Aus'}</span>
    </button>
  );
}

function Connections({ canAdd }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [metrics, setMetrics] = useState(['energy_kcal', 'protein_g', 'weight_kg', 'steps', 'sleep_min']);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data } = useQuery({ queryKey: ['health-connections'], queryFn: () => api.get('/health/connections'), retry: false });
  const { data: settings } = useQuery({ queryKey: ['health-settings'], queryFn: () => api.get('/health/settings'), retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['health-connections'] });
  const failed = () => showToast('Das hat nicht geklappt', 'error');

  const create = useMutation({
    mutationFn: () => api.post('/health/connections', { metrics }),
    onSuccess: (res) => {
      setCreated(res);
      setAdding(false);
      refresh();
    },
    onError: failed,
  });
  const revoke = useMutation({ mutationFn: (id) => api.delete(`/health/connections/${id}`), onSuccess: refresh, onError: failed });
  const toggleSource = useMutation({
    mutationFn: (on) => api.put('/health/settings', { disabled_sources: on ? [] : ['apple_health'] }),
    onSuccess: (res) => {
      queryClient.setQueryData(['health-settings'], res);
      invalidateHealth(queryClient);
    },
    onError: failed,
  });
  const wipe = useMutation({
    mutationFn: () => api.delete('/health/imports/apple_health', { confirm: true }),
    onSuccess: (res) => {
      setConfirmDelete(false);
      invalidateHealth(queryClient);
      showToast(`${res.deleted} importierte Werte gelöscht`);
    },
    onError: failed,
  });
  const active = (data?.connections ?? []).filter((c) => c.active);

  return (
    <>
      <h3 style={heading}>Apple Health</h3>
      <p style={muted}>
        Ein iOS-Kurzbefehl kann Tageswerte senden. Der Zugang darf nur schreiben, nur die gewählten Werte, und läuft nach 180 Tagen ab.
      </p>
      {active.map((c) => (
        <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15 }}>
            {c.label}
            <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)' }}>
              {c.metrics.map((m) => HEALTH_METRICS[m].label).join(', ')}, bis {new Date(c.expires_at).toLocaleDateString('de-DE')}
            </span>
          </span>
          <Button variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(c.id)}>Widerrufen</Button>
        </div>
      ))}
      {created && (
        <div role="status" style={{ ...muted, color: 'var(--text)' }}>
          <p style={{ margin: '0 0 8px' }}>Dieser Zugang wird nur jetzt gezeigt. Trage ihn im Kurzbefehl ein und teile ihn mit niemandem.</p>
          <code style={{ display: 'block', padding: 12, borderRadius: 12, boxShadow: 'var(--shadow-raised)', fontSize: 13, overflowWrap: 'anywhere', userSelect: 'all' }}>{created.token}</code>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <Button style={{ flex: 1 }} onClick={() => navigator.clipboard?.writeText(created.token).then(() => showToast('Kopiert'), failed)}>Kopieren</Button>
            <Button variant="secondary" style={{ flex: 1 }} onClick={() => setCreated(null)}>Fertig</Button>
          </div>
        </div>
      )}
      {adding ? (
        <div style={{ marginBottom: 12 }}>
          <div role="group" aria-label="Werte freigeben" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {HEALTH_METRIC_KEYS.map((m) => (
              <Chip key={m} active={metrics.includes(m)} onClick={() => setMetrics((l) => (l.includes(m) ? l.filter((x) => x !== m) : [...l, m]))}>
                {HEALTH_METRICS[m].label}
              </Chip>
            ))}
          </div>
          <Button fullWidth disabled={!metrics.length || create.isPending} onClick={() => create.mutate()}>Zugang erstellen</Button>
        </div>
      ) : (
        canAdd && !created && <Button variant="secondary" fullWidth onClick={() => setAdding(true)}>Verbindung hinzufügen</Button>
      )}
      <Toggle
        on={!settings?.disabled_sources.includes('apple_health')}
        label="Importierte Werte verwenden"
        detail="Gilt ab heute. Frühere Wochen bleiben, wie sie sind."
        disabled={!settings || toggleSource.isPending}
        onChange={(on) => toggleSource.mutate(on)}
      />
      <Button variant={confirmDelete ? 'danger' : 'ghost'} fullWidth disabled={wipe.isPending} onClick={() => (confirmDelete ? wipe.mutate() : setConfirmDelete(true))}>
        {confirmDelete ? 'Ja, alle importierten Werte löschen' : 'Importierte Werte löschen'}
      </Button>
    </>
  );
}

/** Verbindungen und Einwilligungen an einem Ort, jede einzeln widerrufbar. */
export default function PrivacyDialog({ onClose }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const features = useFeatures();
  const { data: consents } = useQuery({ queryKey: ['coach-consents'], queryFn: () => api.get('/coach/consents'), retry: false });
  const save = useMutation({
    mutationFn: (change) => api.put('/coach/consents', change),
    onSuccess: (res) => {
      queryClient.setQueryData(['coach-consents'], res);
      queryClient.invalidateQueries({ queryKey: ['coach-week'] });
    },
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });
  return (
    <Dialog open onClose={onClose} title="Gesundheit und KI">
      <p style={muted}>Alles hier ist freiwillig und nur für dich. Freunde sehen davon nichts.</p>
      <Connections canAdd={features.health_import} />
      <h3 style={heading}>KI</h3>
      {consents && CONSENTS.map(([scope, label, detail]) => (
        <Toggle key={scope} on={consents[scope]} label={label} detail={detail} disabled={save.isPending} onChange={(on) => save.mutate({ [scope]: on })} />
      ))}
    </Dialog>
  );
}
