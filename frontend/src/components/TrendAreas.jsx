import { Suspense, lazy, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GOAL_METRICS } from 'shared/trends';
import { api } from '../api.js';
import { formatDayKey } from '../lib/planV2Progress.js';
import { numberText } from '../lib/health.js';
import GoalsDialog, { goalText } from './GoalsDialog.jsx';
import ProgressionProposals from './ProgressionProposals.jsx';
import Button from './ui/Button.jsx';
import Card from './ui/Card.jsx';
import Chip from './ui/Chip.jsx';
import Icon from './ui/Icon.jsx';

const MeasurementLog = lazy(() => import('./MeasurementLog.jsx'));
const muted = { margin: 0, fontSize: 14, lineHeight: 1.45, color: 'var(--muted)' };
const line = { margin: '0 0 8px', fontSize: 15, lineHeight: 1.45 };
const de = (v) => numberText(Math.round(v * 10) / 10);
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${de(Math.abs(v))}`;

function Area({ title, summary, children }) {
  return (
    <Card style={{ padding: 0 }}>
      <details className="trend-area">
        <summary style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 64, padding: '10px 18px', cursor: 'pointer', listStyle: 'none' }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 17, fontWeight: 600 }}>{title}</span>
            <span style={{ ...muted, display: 'block' }}>{summary}</span>
          </span>
          <Icon name="chevronDown" size={18} style={{ color: 'var(--muted)' }} />
        </summary>
        <div style={{ padding: '4px 18px 18px' }}>{children}</div>
      </details>
    </Card>
  );
}

// Punkte = Messtage, Linie = 7-Tage-Mittel. Lücken über sieben Tage bleiben offen.
function WeightChart({ points, from, to }) {
  if (points.length < 2) return null;
  const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;
  const values = points.flatMap((p) => [p.value, p.mean]);
  const [low, high] = [Math.min(...values) - 0.5, Math.max(...values) + 0.5];
  const x = (iso) => 4 + ((day(iso) - day(from)) / Math.max(1, day(to) - day(from))) * 292;
  const y = (v) => 76 - ((v - low) / (high - low)) * 72;
  const path = points
    .map((p, i) => `${i === 0 || day(p.date) - day(points[i - 1].date) > 7 ? 'M' : 'L'}${x(p.date).toFixed(1)} ${y(p.mean).toFixed(1)}`)
    .join('');
  return (
    <svg viewBox="0 0 300 80" width="100%" role="img" aria-label={`Gewicht von ${de(points[0].mean)} auf ${de(points.at(-1).mean)} Kilogramm im 7-Tage-Mittel`} style={{ display: 'block', margin: '4px 0 12px' }}>
      {points.map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r="2" fill="var(--muted)" opacity="0.6" />)}
      <path d={path} fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Goals({ goals, metrics }) {
  const list = goals.filter((g) => metrics.includes(g.metric));
  return list.map((g) => (
    <p key={g.id} style={line}>
      Ziel {GOAL_METRICS[g.metric].label}: {goalText(g)}
      <span style={{ ...muted, display: 'block' }}>
        {g.current ? `Stand ${de(g.current.value)} ${g.unit}, ${formatDayKey(g.current.date)}` : 'Noch kein Messwert'}
        {g.baseline_value != null && `, Start ${de(g.baseline_value)} am ${formatDayKey(g.baseline_date, true)}`}
        {g.reached ? '. Erreicht.' : g.share != null ? `. ${Math.round(g.share * 100)} % des Wegs.` : ''}
      </span>
    </p>
  ));
}

/** Kraft, Ausdauer, Körper, Konstanz: Kernaussage sichtbar, Einzelheiten aufklappbar. */
export default function TrendAreas({ today, hasPlan, proposals }) {
  const [range, setRange] = useState('30d');
  const [goalsOpen, setGoalsOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ['trends', range],
    queryFn: () => api.get(`/progress/trends?range=${range}`),
    retry: false,
    placeholderData: (previous) => previous,
  });
  if (isError) return <p style={{ ...muted, marginBottom: 16 }}>Die Entwicklung konnte gerade nicht geladen werden.</p>;
  if (!data) return null;
  const { strength, endurance, body, consistency, goals } = data;
  const { weight, waist } = body;
  const improved = strength.filter((f) => f.kind !== 'held');
  const current = Object.fromEntries(goals.filter((g) => g.current).map((g) => [g.metric, g.current]));
  if (weight.mean != null) current.weight_kg = { value: weight.mean, date: today };
  if (waist.latest) current.waist_cm = waist.latest;
  const weeks = consistency.weeks;

  return (
    <section aria-label="Entwicklung">
      <h2 style={{ margin: '24px 0 10px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>Entwicklung</h2>
      <div role="group" aria-label="Zeitraum" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        {[['30d', '30 Tage'], ['90d', '90 Tage'], ...(hasPlan ? [['plan', 'Seit Planstart']] : [])].map(([key, label]) => (
          <Chip key={key} active={range === key} onClick={() => setRange(key)}>{label}</Chip>
        ))}
      </div>

      <Area title="Kraft" summary={improved.length ? `${improved.length} ${improved.length === 1 ? 'Übung' : 'Übungen'} verbessert` : strength.length ? 'Leistung gehalten' : 'Noch kein direkter Vergleich'}>
        {strength.length === 0 && <p style={{ ...muted, marginBottom: 8 }}>Verglichen wird nur dieselbe Übung mit gleicher Satzzahl, Last und Unterstützung aus normalen Einheiten.</p>}
        {strength.map((f) => (
          <p key={f.exercise_id} style={line}>
            {f.text}
            <span style={{ ...muted, display: 'block' }}>{formatDayKey(f.dates[0])} → {formatDayKey(f.dates[1])}{f.load_unit === 'per_hand' && ', Gewicht je Hand'}</span>
          </p>
        ))}
        <Goals goals={goals} metrics={['pushups', 'pullups', 'hang_s']} />
        {proposals?.length > 0 && <ProgressionProposals proposals={proposals} bare />}
      </Area>

      <Area title="Ausdauer" summary={endurance.longest ? `Längster Lauf am Stück ${de(endurance.longest.continuous_min)} min` : 'Noch kein Lauf erfasst'}>
        {endurance.runs.slice(-6).map((r, i) => (
          <p key={`${r.date}-${i}`} style={line}>
            {formatDayKey(r.date)}: {de(r.continuous_min)} min am Stück
            {r.total_min > r.continuous_min && <span style={{ ...muted, display: 'block' }}>{de(r.total_min)} min mit Gehpausen{!r.complete && ', vorzeitig beendet'}</span>}
          </p>
        ))}
        <Goals goals={goals} metrics={['longest_run_min', 'steps']} />
        {!endurance.runs.length && <p style={muted}>Intervalle aus dem Plan und Messwerte erscheinen hier.</p>}
      </Area>

      <Area title="Körper" summary={weight.mean != null ? `Gewicht Ø ${de(weight.mean)} kg aus ${weight.n} ${weight.n === 1 ? 'Messtag' : 'Messtagen'}` : 'Keine Messwerte der letzten sieben Tage'}>
        <WeightChart points={weight.points} from={data.from} to={data.to} />
        {weight.mean != null && (
          <p style={line}>
            {weight.comparable ? `${signed(weight.change)} kg zur Vorwoche` : 'Vergleich zur Vorwoche ab drei Messtagen je Woche'}
          </p>
        )}
        {waist.latest && (
          <p style={line}>
            Taille {de(waist.latest.value)} cm am {formatDayKey(waist.latest.date)}
            {waist.first.date !== waist.latest.date && ` (${signed(waist.latest.value - waist.first.value)} cm seit ${formatDayKey(waist.first.date)})`}
          </p>
        )}
        <Goals goals={goals} metrics={['weight_kg', 'waist_cm', 'protein_g', 'energy_kcal', 'carbs_g', 'fat_g', 'fiber_g', 'sleep_min']} />
        <Button variant="secondary" fullWidth ariaPressed={logOpen} onClick={() => setLogOpen((o) => !o)}>{logOpen ? 'Messwerte ausblenden' : 'Messwerte eintragen'}</Button>
        {logOpen && <div style={{ marginTop: 14 }}><Suspense fallback={null}><MeasurementLog today={today} bare /></Suspense></div>}
      </Area>

      <Area title="Konstanz" summary={`${consistency.training_days} ${consistency.training_days === 1 ? 'Trainingstag' : 'Trainingstage'} im Zeitraum`}>
        {weeks.map((w) => (
          <p key={w.monday} style={{ ...line, display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <span>Woche ab {formatDayKey(w.monday)}</span>
            <span style={{ fontWeight: 600 }}>{w.all_paused ? 'Pausiert' : `${w.done} von ${w.planned}`}</span>
          </p>
        ))}
        {!weeks.length && <p style={muted}>{consistency.workouts} Workouts. Mit festen Terminen siehst du hier jede Woche.</p>}
      </Area>

      <Button variant="secondary" fullWidth onClick={() => setGoalsOpen(true)} style={{ marginBottom: 16 }}>
        {goals.length ? 'Ziele bearbeiten' : 'Persönliches Ziel setzen'}
      </Button>
      {goalsOpen && <GoalsDialog goals={goals} current={current} today={today} onClose={() => setGoalsOpen(false)} />}
    </section>
  );
}
