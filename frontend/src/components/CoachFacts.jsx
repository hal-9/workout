import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useFeatures } from '../lib/health.js';
import Button from './ui/Button.jsx';

const ANSWERS = { zeit: 'Wenig Zeit', erholung: 'Müde oder Muskelkater', anderes: 'Etwas anderes' };
const quiet = { fontSize: 14, minHeight: 44, padding: '0 12px' };

/** Regelbasierte Beobachtungen der Woche. Vorschläge ändern nie etwas von selbst. */
export default function CoachFacts({ monday }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const enabled = useFeatures().coaching === true;
  const key = ['coach-week', monday];
  const { data } = useQuery({ queryKey: key, queryFn: () => api.get(`/coach/weeks/${monday}`), enabled, retry: false });
  const decide = useMutation({
    mutationFn: (body) => api.post('/coach/decisions', body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const phrase = useMutation({
    mutationFn: () => api.post(`/coach/weeks/${monday}/text`),
    onSuccess: (res) => queryClient.setQueryData(key, res),
  });
  if (!enabled || !data?.facts.length) return null;

  return (
    <section aria-label="Beobachtungen">
      <h2 style={{ margin: '24px 0 8px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>Beobachtungen</h2>
      {data.intro && <p style={{ margin: '0 0 8px', fontSize: 15, lineHeight: 1.45 }}>{data.intro}</p>}
      <ul className="hx-tray">
        {data.facts.map((f) => (
          <li key={f.id} style={{ padding: '12px 8px' }}>
            <p style={{ margin: 0, fontSize: 15, lineHeight: 1.45 }}>{f.text}</p>
            {f.action?.id === 'answer_reason' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {f.action.options.map((answer) => (
                  <Button key={answer} variant="secondary" style={quiet} disabled={decide.isPending} onClick={() => decide.mutate({ fact_id: f.id, decision: 'answered', answer })}>
                    {ANSWERS[answer]}
                  </Button>
                ))}
              </div>
            )}
            {f.action && f.action.id !== 'answer_reason' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                <Button variant="secondary" style={quiet} onClick={() => navigate('/plan?prioritaeten=1')}>{f.action.label}</Button>
                <Button variant="ghost" style={quiet} disabled={decide.isPending} onClick={() => decide.mutate({ fact_id: f.id, decision: 'later' })}>Später</Button>
                <Button variant="ghost" style={quiet} disabled={decide.isPending} onClick={() => decide.mutate({ fact_id: f.id, decision: 'dismissed' })}>Ablehnen</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {data.consents.weekly_ai && data.source !== 'ai' && (
        <Button variant="ghost" style={{ ...quiet, marginTop: 4 }} disabled={phrase.isPending} onClick={() => phrase.mutate()}>
          {phrase.isPending ? 'Wird formuliert…' : phrase.isSuccess ? 'Kein Text verfügbar' : 'Mit KI einleiten lassen'}
        </Button>
      )}
    </section>
  );
}
