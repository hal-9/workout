import { lazy, Suspense, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import {
  DEFAULT_STEP_GOALS,
  formatDayKey,
  formatStepGoal,
  isCheckpointWeek,
  nextCheckpoint,
  stepGoalForWeek,
  weekdayShort,
} from '../lib/planV2Progress.js';
import Button from './ui/Button.jsx';
import Card from './ui/Card.jsx';
import Chip from './ui/Chip.jsx';
import { useToast } from '../context/ToastContext.jsx';

const MeasurementLog = lazy(() => import('./MeasurementLog.jsx'));

const label = { fontSize: 13, color: 'var(--muted)' };
const value = { fontSize: 15, fontWeight: 600, textAlign: 'right' };
const row = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '10px 0' };

function nextLabel(active) {
  if (active.status === 'finished') return 'Plan abgeschlossen';
  const slot = active.next_slot;
  if (!slot) return 'Diese Woche alles erledigt';
  const day = slot.date === active.today ? 'Heute' : `${weekdayShort(slot.date)} ${formatDayKey(slot.date)}`;
  return `${slot.status === 'active' ? 'Läuft · ' : ''}${day} · ${slot.name}`;
}

// Knapper Kopf für v2-Pläne: Woche, Termine, nächste Handlung, Checkpoints, Begleitziele.
export default function PlanV2Progress({ active, today, companionGoals }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [logOpen, setLogOpen] = useState(false);

  const saveGoals = useMutation({
    mutationFn: (on) => api.put('/me/companion-goals', { goals: { steps: on ? DEFAULT_STEP_GOALS.steps : null } }),
    onSuccess: (user) => queryClient.setQueryData(['me'], user),
    onError: () => showToast('Speichern fehlgeschlagen', 'error'),
  });

  const day = active.today ?? today;
  const checkpoints = active.checkpoints ?? [];
  const upcoming = nextCheckpoint(checkpoints, day);
  const stepsOn = Boolean(companionGoals?.steps);
  const stepGoal = formatStepGoal(stepGoalForWeek(companionGoals, active.week));
  const suggestLog = isCheckpointWeek(checkpoints, day);

  return (
    <>
      <Card>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
          {active.week ? `Woche ${active.week}/${active.weeks}` : active.name}
        </h2>
        {active.week && <p style={{ ...label, margin: '2px 0 4px' }}>{active.name}</p>}

        <div className="px-rows">
          {active.week && (
            <div style={row}>
              <span style={label}>Termine diese Woche</span>
              <span style={value}>
                {active.done_this_week}/{active.planned_this_week}
              </span>
            </div>
          )}
          <div style={row}>
            <span style={label}>Als Nächstes</span>
            <span style={value}>{nextLabel(active)}</span>
          </div>
          {checkpoints.length > 0 && (
            <div style={row}>
              <span style={label}>Checkpoints</span>
              <span style={{ ...value, fontWeight: 500 }}>
                {checkpoints.map((c, i) => {
                  const isNext = c === upcoming;
                  const past = c.date < day;
                  return (
                    <span key={c.week}>
                      {i > 0 && ' · '}
                      <span
                        style={{
                          color: isNext ? 'var(--primary)' : past ? 'var(--muted)' : 'var(--text)',
                          fontWeight: isNext ? 700 : 500,
                          textDecoration: past ? 'line-through' : undefined,
                        }}
                        aria-label={isNext ? `Nächster Checkpoint ${formatDayKey(c.date, true)}` : undefined}
                      >
                        {formatDayKey(c.date, i === checkpoints.length - 1)}
                      </span>
                    </span>
                  );
                })}
              </span>
            </div>
          )}
          <div style={{ ...row, alignItems: 'center' }}>
            <span style={label}>
              Schrittziel
              {stepsOn && stepGoal && (
                <span style={{ display: 'block', ...value, textAlign: 'left', marginTop: 2 }}>Ø {stepGoal} / Tag</span>
              )}
            </span>
            <Chip
              active={stepsOn}
              onClick={() => saveGoals.mutate(!stepsOn)}
              ariaLabel={stepsOn ? 'Schrittziele ausschalten' : 'Schrittziele einschalten'}
              style={{ minHeight: 36, padding: '6px 14px' }}
            >
              {stepsOn ? 'An' : 'Aus'}
            </Chip>
          </div>
        </div>

        {suggestLog && !logOpen && (
          <p style={{ ...label, margin: '8px 0 0' }}>Checkpoint-Woche — guter Zeitpunkt für Messwerte (freiwillig).</p>
        )}
        <Button
          variant="secondary"
          fullWidth
          ariaPressed={logOpen}
          onClick={() => setLogOpen((o) => !o)}
          style={{ marginTop: 12 }}
        >
          {logOpen ? 'Messwerte ausblenden' : 'Messwerte eintragen'}
        </Button>
      </Card>
      {logOpen && (
        <Suspense fallback={null}>
          <MeasurementLog today={day} />
        </Suspense>
      )}
    </>
  );
}
