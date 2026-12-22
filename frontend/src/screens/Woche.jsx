import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { V2_TIMEZONE, addDays, localDateOf, mondayOf } from 'shared';
import { HEALTH_METRICS } from 'shared/healthMetrics';
import { api } from '../api.js';
import CoachFacts from '../components/CoachFacts.jsx';
import HealthDayDialog from '../components/HealthDayDialog.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import Card from '../components/ui/Card.jsx';
import Icon from '../components/ui/Icon.jsx';
import LoadingScreen from '../components/ui/LoadingScreen.jsx';
import { formatMetric, useHealthDays } from '../lib/health.js';
import { formatDayKey, weekdayShort } from '../lib/planV2Progress.js';
import '../styles/heute.css';

const heading = { margin: '24px 0 8px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' };
const muted = { fontSize: 13, lineHeight: 1.45, color: 'var(--muted)' };
const pager = { width: 44, height: 44, flexShrink: 0, borderRadius: '50%', border: 'none', background: 'var(--bg)', color: 'var(--text)', display: 'grid', placeItems: 'center' };
const METRICS = ['protein_g', 'energy_kcal', 'steps', 'sleep_min', 'weight_kg'];
const MODES = [['normal', 'normal'], ['light', 'leicht'], ['short', 'kurz']];

function MetricRow({ metric, data }) {
  const group = HEALTH_METRICS[metric].group;
  const basis =
    data.n === 0
      ? group === 'nutrition' ? 'Noch kein vollständiger Tag' : 'Keine Daten'
      : `Ø aus ${data.n} von ${data.possible} ${group === 'nutrition' ? 'Tagen, nur vollständige' : 'Tagen'}`;
  const change = data.change;
  return (
    <li style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '12px 8px' }}>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{HEALTH_METRICS[metric].label}</span>
        <span style={{ ...muted, display: 'block' }}>{basis}</span>
        {data.goal && data.goal.recorded > 0 && <span style={{ ...muted, display: 'block' }}>Ziel an {data.goal.text}</span>}
      </span>
      <span style={{ textAlign: 'right', flexShrink: 0 }}>
        {data.value != null && <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>{formatMetric(metric, data.value)}</span>}
        {change != null && (
          <span style={{ ...muted, display: 'block' }}>
            {change > 0 ? '+' : change < 0 ? '−' : '±'}
            {formatMetric(metric, Math.abs(change))} zur Vorwoche
          </span>
        )}
      </span>
    </li>
  );
}

function PlanSummary({ report }) {
  const { plan } = report;
  if (plan?.all_paused) return <p style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Pausiert</p>;
  const modes = plan ? MODES.filter(([k]) => k !== 'normal' && plan.modes[k]).map(([k, l]) => `${plan.modes[k]} ${l}`) : [];
  const notes = plan
    ? [modes.length && `davon ${modes.join(', ')}`, plan.missed && `${plan.missed} verpasst`, plan.paused && `${plan.paused} pausiert`].filter(Boolean)
    : [];
  return (
    <>
      <p style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>
        {plan ? `${plan.done} von ${plan.planned} Terminen` : `${report.workouts} ${report.workouts === 1 ? 'Workout' : 'Workouts'}`}
      </p>
      {notes.length > 0 && <p style={{ ...muted, margin: '2px 0 0' }}>{notes.join(', ')}</p>}
    </>
  );
}

/** Wochenbericht: rechnet bei jedem Öffnen neu, Korrekturen wirken sofort. */
export default function Woche() {
  const today = localDateOf(new Date(), V2_TIMEZONE);
  const thisMonday = mondayOf(today);
  const [monday, setMonday] = useState(thisMonday);
  const [editing, setEditing] = useState(null);
  const sunday = addDays(monday, 6);
  const { data: report, isError, isLoading } = useQuery({
    queryKey: ['week-report', monday],
    queryFn: () => api.get(`/progress/weeks/${monday}`),
    retry: false,
  });
  const { data: health } = useHealthDays(monday, sunday);
  const days = (health?.days ?? []).filter((d) => d.local_date <= today);
  const run = report?.endurance.longest;

  return (
    <div className="wrap">
      <PageHeader title="Wochenbericht" />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, margin: '0 0 16px' }}>
        <button type="button" className="btn btn-secondary" style={pager} aria-label="Vorherige Woche" onClick={() => setMonday(addDays(monday, -7))}>
          <Icon name="chevronRight" size={20} style={{ transform: 'scaleX(-1)' }} />
        </button>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{formatDayKey(monday)} – {formatDayKey(sunday, true)}</div>
          {report?.status === 'preliminary' && <div style={muted}>Vorläufig bis Sonntagabend</div>}
        </div>
        <button type="button" className="btn btn-secondary" disabled={monday === thisMonday} style={{ ...pager, opacity: monday === thisMonday ? 0.35 : 1 }} aria-label="Nächste Woche" onClick={() => setMonday(addDays(monday, 7))}>
          <Icon name="chevronRight" size={20} />
        </button>
      </div>

      {isLoading && <LoadingScreen label="Bericht wird geladen…" />}
      {isError && <p style={{ color: 'var(--danger)' }}>Der Bericht konnte nicht geladen werden.</p>}
      {report && (
        <>
          <Card>
            <PlanSummary report={report} />
          </Card>

          {(report.strength.length > 0 || run) && (
            <>
              <h2 style={heading}>Kraft und Ausdauer</h2>
              <ul className="hx-tray">
                {report.strength.map((f) => (
                  <li key={f.exercise_id} style={{ padding: '12px 8px', fontSize: 15, lineHeight: 1.45 }}>
                    {f.text}
                    <span style={{ ...muted, display: 'block' }}>
                      {formatDayKey(f.dates[0])} → {formatDayKey(f.dates[1])}
                      {f.load_unit === 'per_hand' && ', Gewicht je Hand'}
                    </span>
                  </li>
                ))}
                {run && (
                  <li style={{ padding: '12px 8px', fontSize: 15, lineHeight: 1.45 }}>
                    Längster Lauf am Stück: {String(run.continuous_min).replace('.', ',')} min
                    {run.total_min > run.continuous_min && (
                      <span style={{ ...muted, display: 'block' }}>Ganze Einheit mit Gehpausen: {String(run.total_min).replace('.', ',')} min</span>
                    )}
                  </li>
                )}
              </ul>
            </>
          )}

          <CoachFacts monday={monday} />

          <h2 style={heading}>Tageswerte</h2>
          <ul className="hx-tray">
            {METRICS.map((m) => <MetricRow key={m} metric={m} data={report.metrics[m]} />)}
          </ul>

          <h2 style={heading}>Tage</h2>
          <ul className="hx-tray">
            {days.map((d) => {
              const parts = ['protein_g', 'energy_kcal', 'steps', 'sleep_min'].filter((m) => d.metrics[m]).map((m) => formatMetric(m, d.metrics[m].value));
              const food = d.metrics.protein_g || d.metrics.energy_kcal;
              return (
                <li key={d.local_date}>
                  <button type="button" className="hx-row" onClick={() => setEditing(d)} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, minHeight: 56, padding: '8px', background: 'none', border: 'none', borderRadius: 12, color: 'var(--text)', textAlign: 'left', cursor: 'pointer' }}>
                    <span style={{ width: 68, flexShrink: 0, fontSize: 15, fontWeight: 600 }}>{weekdayShort(d.local_date)} {formatDayKey(d.local_date)}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: parts.length ? 'var(--text)' : 'var(--muted)' }}>
                      {parts.length ? parts.join(', ') : 'Keine Daten'}
                      {food && d.nutrition.status !== 'complete' && <span style={{ ...muted, display: 'block' }}>Ernährung unvollständig</span>}
                    </span>
                    <span style={{ fontSize: 13, color: 'var(--muted)' }}>Ändern</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <Link to="/mahlzeiten" className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 999, marginTop: 16, color: 'var(--text)', textDecoration: 'none', fontSize: 15, fontWeight: 600 }}>
            Meine Mahlzeiten
          </Link>
        </>
      )}
      {editing && <HealthDayDialog day={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
