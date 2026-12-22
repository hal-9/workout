import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';
import {
  DEFAULT_STEP_GOALS,
  MEASUREMENT_FIELDS,
  formatDayKey,
  formatStepGoal,
  isCheckpointWeek,
  measurementText,
  nextCheckpoint,
  stepGoalForWeek,
  weekdayShort,
} from '../lib/planV2Progress.js';
import Button from './ui/Button.jsx';
import Card from './ui/Card.jsx';
import Chip from './ui/Chip.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useFeatures } from '../lib/health.js';
import CheckpointDialog from './CheckpointDialog.jsx';
import NextBlockDialog from './NextBlockDialog.jsx';

const label = { fontSize: 13, color: 'var(--muted)' };
const value = { fontSize: 15, fontWeight: 600, textAlign: 'right' };
const row = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '10px 0' };

export function nextLabel(active) {
  if (active.status === 'finished') return 'Plan abgeschlossen';
  const slot = active.next_slot;
  if (!slot) return 'Diese Woche alles erledigt';
  const day = slot.date === active.today ? 'Heute' : `${weekdayShort(slot.date)} ${formatDayKey(slot.date)}`;
  return `${slot.status === 'active' ? 'Läuft · ' : ''}${day} · ${slot.name}`;
}

const CHECKPOINT_ACTION = { open: 'starten', missed: 'nachtragen', draft: 'fortsetzen', skipped: 'doch machen', done: 'ansehen oder korrigieren' };

// Abschluss nach der letzten Woche: Termine und was die Tests gegenüber vorher zeigen.
function finalReport(checkpoint, active) {
  const due = active.slots.filter((s) => s.status !== 'paused');
  const done = due.filter((s) => s.status === 'done').length;
  const better = checkpoint.tests.filter((t) => t.compare?.change).map((t) => {
    const f = MEASUREMENT_FIELDS.find((x) => x.key === t.metric);
    const sign = t.compare.change > 0 ? '+' : '−';
    return `${f.label} ${sign}${measurementText(Math.abs(t.compare.change))} ${f.unit}`;
  });
  return `Abschluss: ${done} von ${due.length} Terminen.${better.length ? ` Seit dem letzten Test: ${better.join(', ')}.` : ''}`;
}

// Knapper Kopf für v2-Pläne: Woche, Termine, nächste Handlung, Checkpoints, Begleitziele.
export default function PlanV2Progress({ active, today, companionGoals, plan }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const features = useFeatures();
  const [openWeek, setOpenWeek] = useState(null);
  const [blockOpen, setBlockOpen] = useState(false);
  const { data: view } = useQuery({ queryKey: ['checkpoints'], queryFn: () => api.get('/plan/checkpoints'), retry: false });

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
  const inCheckpointWeek = isCheckpointWeek(checkpoints, day);
  const started = (view?.checkpoints ?? []).filter((c) => c.status !== 'upcoming');
  const lastDone = view?.checkpoints.findLast((c) => c.final && c.status === 'done');
  const ending = active.status === 'finished' || active.week >= active.weeks - 1;

  return (
    <>
      <Card>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em' }}>
          {active.week ? `Woche ${active.week}/${active.weeks}` : active.name}
        </h2>
        {active.week && <p style={{ ...label, margin: '2px 0 4px' }}>{active.name}</p>}

        <div className="px-rows">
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
              style={{ minHeight: 44, padding: '6px 14px' }}
            >
              {stepsOn ? 'An' : 'Aus'}
            </Chip>
          </div>
        </div>

        {inCheckpointWeek && <p style={{ ...label, margin: '8px 0 0' }}>Checkpoint-Woche. Die Tests sind freiwillig.</p>}
        {started.map((c) => (
          <Button key={c.week} variant="secondary" fullWidth onClick={() => setOpenWeek(c.week)} style={{ marginTop: 10 }}>
            Checkpoint Woche {c.week}: {CHECKPOINT_ACTION[c.status]}
          </Button>
        ))}
        {lastDone && <p style={{ ...label, margin: '10px 0 0' }}>{finalReport(lastDone, active)}</p>}
        {ending && plan?.schema_version === 2 && features.coaching && (
          <Button fullWidth onClick={() => setBlockOpen(true)} style={{ marginTop: 10 }}>Nächsten Block ansehen</Button>
        )}
      </Card>
      {openWeek != null && <CheckpointDialog key={openWeek} checkpoint={started.find((c) => c.week === openWeek)} today={day} onClose={() => setOpenWeek(null)} />}
      {blockOpen && <NextBlockDialog plan={plan} onClose={() => setBlockOpen(false)} />}
    </>
  );
}
