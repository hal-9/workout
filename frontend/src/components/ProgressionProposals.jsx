import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import {
  formatEvidenceEntry,
  formatProposalChange,
  formatProposalValue,
  formatSnoozedUntil,
  isHintProposal,
  proposalEffect,
  proposalHeadline,
  proposalWhy,
} from '../lib/progressionView.js';
import Card from './ui/Card.jsx';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';
import { useToast } from '../context/ToastContext.jsx';

// `bare`: ohne eigene Karte und Überschrift — eingebettet in „Was ist mein nächster Schritt?".
export default function ProgressionProposals({ proposals: list, deload, bare = false }) {
  const proposals = list ?? [];
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [openWhy, setOpenWhy] = useState(null);

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['plan'] });
    queryClient.invalidateQueries({ queryKey: ['plan-schedule'] });
    queryClient.invalidateQueries({ queryKey: ['progression-proposals'] });
  }

  const applyMutation = useMutation({
    mutationFn: (exerciseIds) => api.post('/progression/apply', { exercise_ids: exerciseIds }),
    onSuccess: () => {
      refresh();
      showToast('Plan aktualisiert');
    },
    onError: () => showToast('Übernahme fehlgeschlagen', 'error'),
  });

  const snoozeMutation = useMutation({
    mutationFn: (exerciseIds) => api.post('/progression/snooze', { exercise_ids: exerciseIds }),
    onSuccess: (res) => {
      refresh();
      const until = formatSnoozedUntil(res?.snoozed_until);
      showToast(until ? `Verschoben — wieder ab ${until}` : 'Verschoben');
    },
    onError: () => showToast('Verschieben fehlgeschlagen', 'error'),
  });

  const unavailableMutation = useMutation({
    mutationFn: (exerciseId) => api.post('/progression/unavailable', { exercise_id: exerciseId }),
    onSuccess: (res) => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ['unavailable-weights'] });
      showToast(`${String(res.weight_kg).replace('.', ',')} kg gemerkt — stattdessen eine Wiederholung mehr`);
    },
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });

  const busy = applyMutation.isPending || snoozeMutation.isPending || unavailableMutation.isPending;

  if (!proposals.length && !deload) return null;

  const Wrap = bare ? 'div' : Card;
  return (
    <Wrap>
      {!bare && (
        <>
          <h3 style={{ margin: '0 0 4px', fontSize: 16 }}>Empfehlungen</h3>
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '0 0 12px' }}>
            Vorschläge für den Plan — nichts ändert sich, bis du übernimmst.
          </p>
        </>
      )}
      {deload && (
        <p style={{ fontSize: 12, color: 'var(--accent)', margin: '0 0 12px' }}>
          Deload-Woche — Gewichte etwas zurücknehmen.
        </p>
      )}
      {proposals.map((p) => {
        const whyOpen = openWhy === p.exercise_id;
        const hint = isHintProposal(p);
        return (
          <div
            key={p.exercise_id}
            style={{ padding: bare ? '8px 0 0' : '12px 0', borderBottom: bare ? 'none' : '1px solid var(--line)' }}
          >
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.name}</div>
            <div style={{ fontWeight: 600, fontSize: 15, marginTop: 2 }}>{proposalHeadline(p)}</div>
            {!hint && (
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--primary)', marginTop: 4 }}>
                {formatProposalChange(p)}
              </div>
            )}
            {p.big_jump && (
              <p
                role="note"
                style={{ fontSize: 13, fontWeight: 600, color: 'var(--accent)', margin: '8px 0 0', lineHeight: 1.45 }}
              >
                Großer Sprung: {formatProposalValue(p, 'from')} → {formatProposalValue(p, 'to')}. Nur übernehmen, wenn
                es sauber geht — sonst beibehalten und mehr Wiederholungen machen.
              </p>
            )}

            <p style={{ fontSize: 13, color: 'var(--text)', margin: '8px 0 0', lineHeight: 1.45 }}>{proposalWhy(p)}</p>
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: '4px 0 0', lineHeight: 1.45 }}>
              {proposalEffect(p)}
            </p>

            {p.evidence?.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setOpenWhy(whyOpen ? null : p.exercise_id)}
                  aria-expanded={whyOpen}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'none',
                    border: 'none',
                    color: 'var(--muted)',
                    fontSize: 13,
                    fontWeight: 500,
                    padding: '8px 0',
                    minHeight: 44,
                    cursor: 'pointer',
                  }}
                >
                  {whyOpen ? 'Belege ausblenden' : 'Belege anzeigen'}
                  <Icon name="chevronDown" size={16} style={{ transform: whyOpen ? 'rotate(180deg)' : undefined }} />
                </button>
                {whyOpen && (
                  <div style={{ marginBottom: 4 }}>
                    {p.evidence.map((entry, i) => (
                      <div
                        key={entry.session_id ?? i}
                        style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--muted)', marginTop: 3 }}
                      >
                        {formatEvidenceEntry(entry)}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {!hint && (
                <Button
                  variant="secondary"
                  onClick={() => applyMutation.mutate([p.exercise_id])}
                  disabled={busy}
                  style={{ padding: '8px 12px', fontSize: 13, minHeight: 36 }}
                >
                  Übernehmen
                </Button>
              )}
              {/* Beibehalten = bis nächste Woche ausblenden; der Plan bleibt wie er ist. */}
              <Button
                variant="ghost"
                onClick={() => snoozeMutation.mutate([p.exercise_id])}
                disabled={busy}
                style={{ padding: '8px 12px', fontSize: 13, minHeight: 36 }}
              >
                {p.big_jump ? 'Beibehalten' : hint ? 'Ausblenden' : 'Nächste Woche nochmal'}
              </Button>
              {!hint && p.field === 'default_weight_kg' && (
                <Button
                  variant="ghost"
                  onClick={() => unavailableMutation.mutate(p.exercise_id)}
                  disabled={busy}
                  style={{ padding: '8px 12px', fontSize: 13, minHeight: 36 }}
                >
                  Hab ich nicht
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </Wrap>
  );
}
