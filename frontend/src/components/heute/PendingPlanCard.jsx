import Card from '../ui/Card.jsx';
import { formatDay } from '../../lib/planV2Today.js';

// Vorgemerkter Plan: alter Plan läuft bis zum Start weiter, kein Training vorab.
export default function PendingPlanCard({ pending }) {
  return (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 16 }}>{pending.name}</div>
      <div style={{ marginTop: 4, fontSize: 14, color: 'var(--muted)' }}>
        Startet am {formatDay(pending.start_date)}
        {pending.days_until_start > 0 ? ` (in ${pending.days_until_start} ${pending.days_until_start === 1 ? 'Tag' : 'Tagen'})` : ''}.
      </div>
    </Card>
  );
}
