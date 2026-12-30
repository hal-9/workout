import { Suspense, lazy, useState } from 'react';
import { addDays } from 'shared';
import { numberText, useHealthDays } from '../../lib/health.js';
import { BASELINE_DAYS, planJourney, weightSinceStart } from '../../lib/planJourney.js';
import { formatDayKey } from '../../lib/planV2Progress.js';
import Button from '../ui/Button.jsx';
import Card from '../ui/Card.jsx';
import Dialog from '../ui/Dialog.jsx';

const MeasurementLog = lazy(() => import('../MeasurementLog.jsx'));
const muted = { fontSize: 13, color: 'var(--muted)' };

// Der ganze Plan auf einen Blick: jedes erledigte Workout füllt den Balken, darunter das Gewicht.
export default function PlanJourneyCard({ active }) {
  const [logOpen, setLogOpen] = useState(false);
  const { today, start_date: start } = active;
  const { done, total, percent } = planJourney(active.slots);
  const { data: base } = useHealthDays(addDays(start, -BASELINE_DAYS), addDays(start, BASELINE_DAYS));
  const { data: recent } = useHealthDays(addDays(today, -30), today);
  const weight = weightSinceStart(base?.days, recent?.days, start);

  return (
    <Card style={{ marginBottom: 12 }}>
      <div style={{ ...muted, display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <span style={{ minWidth: 0 }}>{active.name}</span>
        <span style={{ whiteSpace: 'nowrap' }}>Woche {active.week}/{active.weeks}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, margin: '6px 0 10px' }}>
        <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>{done} von {total} Workouts</span>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{percent} %</span>
      </div>
      <div
        role="progressbar"
        aria-label="Fortschritt im Plan"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${done} von ${total} Workouts erledigt`}
        style={{ height: 12, borderRadius: 999, background: 'var(--line)', overflow: 'hidden' }}
      >
        <div
          style={{
            width: `${total ? (done / total) * 100 : 0}%`,
            height: '100%',
            borderRadius: 999,
            background: 'linear-gradient(90deg, var(--grad-from), var(--grad-to))',
          }}
        />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 14 }}>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>
            {weight ? `${numberText(weight.kg)} kg` : 'Gewicht'}
          </span>
          <span style={{ ...muted, display: 'block' }}>
            {!weight && 'Keine Messung in den letzten 30 Tagen'}
            {weight?.change != null &&
              `${weight.change > 0 ? '+' : weight.change < 0 ? '−' : '±'}${numberText(Math.abs(weight.change))} kg seit ${formatDayKey(weight.baseline.date)}`}
            {weight && weight.change == null && `Gemessen am ${formatDayKey(weight.date)}`}
          </span>
        </span>
        <Button variant="secondary" onClick={() => setLogOpen(true)} style={{ flexShrink: 0, fontSize: 14, padding: '0 16px' }}>
          Gewicht eintragen
        </Button>
      </div>
      <Dialog open={logOpen} onClose={() => setLogOpen(false)} ariaLabel="Messwerte eintragen">
        <Suspense fallback={null}>
          <MeasurementLog today={today} bare />
        </Suspense>
      </Dialog>
    </Card>
  );
}
