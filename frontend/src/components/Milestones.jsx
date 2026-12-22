import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import Card from './ui/Card.jsx';
import Icon from './ui/Icon.jsx';

/** Belegte Meilensteine. Ansehen genügt, um „neu“ zu erledigen — keine Mitteilungen. */
export default function Milestones() {
  const { data } = useQuery({ queryKey: ['milestones'], queryFn: () => api.get('/milestones'), retry: false });
  const hasNew = data?.achieved.some((m) => m.is_new);
  useEffect(() => {
    if (hasNew) api.post('/milestones/seen').catch(() => {});
  }, [hasNew]);
  if (!data?.achieved.length) return null;
  return (
    <Card>
      <h2 style={{ margin: '0 0 6px', fontSize: 17, fontWeight: 600 }}>Meilensteine</h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {data.achieved.map((m) => (
          <li key={`${m.rule}${m.period}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', fontSize: 15 }}>
            <Icon name="check" size={18} style={{ color: 'var(--primary)' }} />
            <span style={{ flex: 1, minWidth: 0 }}>{m.label}{m.is_new && <strong style={{ color: 'var(--primary)' }}> Neu</strong>}</span>
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>{formatDayKey(m.achieved_on, true)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
