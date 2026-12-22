import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { addDays } from 'shared';
import { api } from '../api.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import { SOURCE_LABELS, formatMetric, useHealthDays } from '../lib/health.js';
import Card from './ui/Card.jsx';
import Icon from './ui/Icon.jsx';

const SHOWN = ['protein_g', 'energy_kcal', 'steps', 'sleep_min'];
const LABELS = { protein_g: 'Protein', energy_kcal: 'Energie', steps: 'Schritte', sleep_min: 'Schlaf' };

function goalNote(goal, metric, entry, isToday) {
  if (!goal || !entry || !isToday) return null;
  const { value } = entry;
  if (goal.target_min != null && value < goal.target_min) return `noch ${formatMetric(metric, goal.target_min - value)} bis zum Ziel`;
  if (goal.target_max != null && value > goal.target_max) return `${formatMetric(metric, value - goal.target_max)} über dem Ziel`;
  return 'Ziel erreicht';
}

/** Kompakte Tageswerte. Erscheint nur, wenn es in den letzten sieben Tagen welche gibt. */
export default function HealthCard({ today }) {
  const { data } = useHealthDays(addDays(today, -6), today);
  const { data: goals } = useQuery({ queryKey: ['goals'], queryFn: () => api.get('/goals'), retry: false });
  const days = data?.days ?? [];
  if (!days.some((d) => SHOWN.some((m) => d.metrics[m]))) return null;
  const day = days.at(-1);
  const goalFor = (metric) =>
    goals?.goals.findLast((g) => g.metric === metric && g.start_date <= today && (g.end_date == null || g.end_date >= today));
  const nutrition = day.metrics.protein_g ?? day.metrics.energy_kcal;
  const observed = nutrition?.observed_at && new Date(nutrition.observed_at);

  return (
    <Link to="/woche" style={{ textDecoration: 'none', color: 'inherit', display: 'block' }} aria-label="Tageswerte, zur Wochenansicht">
      <Card style={{ marginTop: 12, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Tageswerte</h2>
          <Icon name="chevronRight" size={18} style={{ color: 'var(--muted)' }} />
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px 16px', margin: '10px 0 0' }}>
          {SHOWN.map((metric) => {
            // Fehlt heute ein Wert, der letzte bekannte — mit Datum, nie als heutiger Wert.
            const source = day.metrics[metric] ? day : days.findLast((d) => d.metrics[metric]);
            const entry = source?.metrics[metric];
            const note = goalNote(goalFor(metric), metric, entry, source === day);
            return (
              <div key={metric} style={{ minWidth: 0 }}>
                <dt style={{ fontSize: 13, color: 'var(--muted)' }}>{LABELS[metric]}</dt>
                <dd style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                  {formatMetric(metric, entry?.value)}
                  {entry && source !== day && (
                    <span style={{ display: 'block', fontSize: 12, fontWeight: 400, color: 'var(--muted)' }}>vom {formatDayKey(source.local_date)}</span>
                  )}
                  {note && <span style={{ display: 'block', fontSize: 12, fontWeight: 400, color: 'var(--muted)' }}>{note}</span>}
                </dd>
              </div>
            );
          })}
        </dl>
        {nutrition && (
          <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--muted)' }}>
            Ernährung {SOURCE_LABELS[nutrition.source]}
            {observed && `, Stand ${observed.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`}
            {day.nutrition.status !== 'complete' && ', unvollständig'}
          </p>
        )}
      </Card>
    </Link>
  );
}
