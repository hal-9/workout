import { compareExercise } from '../../lib/exerciseCompare.js';
import { isExerciseDone } from '../../lib/workoutRows.js';
import ExerciseListCard, { buildCardSubline } from '../ExerciseListCard.jsx';
import IntervalCard from '../IntervalCard.jsx';
import EffortPicker from './EffortPicker.jsx';

/** Übungen der Einheit, in der Vorschau und während des Trainings. */
export default function ExerciseList({
  exercises, isV2, mode, setsByExercise, prefill, replacedNames, intervalProgress, effort, disabled, effortDisabled,
  onOpen, onInterval, onIntervalDone, onEffort, onLoad,
}) {
  return (
    <ol className="hx-tray" aria-label="Übungen">
      {exercises.map((ex, i) => {
        const rows = setsByExercise[ex.id] || [];
        const allLogged = isExerciseDone(rows);
        const prefillSets = prefill?.[ex.id];
        const compare = compareExercise(ex, rows, prefillSets);
        if (isV2 && ex.interval_stage) {
          return (
            <li key={`${ex.id}-${mode}`}>
              <IntervalCard
                exercise={ex}
                initial={intervalProgress[ex.id] ?? null}
                disabled={disabled}
                onProgress={(progress) => onInterval(ex, progress)}
                onFinish={(progress) => onIntervalDone(ex, progress)}
              />
            </li>
          );
        }
        const fromName = replacedNames.get(ex.id);
        const subline = [fromName && `statt ${fromName}`, buildCardSubline(ex, rows, compare)]
          .filter(Boolean)
          .join(' · ');
        return (
          <li key={ex.id}>
            <ExerciseListCard
              exercise={ex}
              index={i + 1}
              rows={rows}
              subline={subline}
              onOpen={() => onOpen(ex.id)}
            />
            {isV2 && ex.timed?.weight_kg != null && !allLogged && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 8px 12px 36px', fontSize: 13, color: 'var(--muted)' }}>
                Last je Hand
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.5"
                  value={rows.find((r) => !r.logged)?.load_kg ?? ex.timed.weight_kg}
                  onChange={(e) => onLoad(ex.id, e.target.value)}
                  style={{ width: 64, minHeight: 44, borderRadius: 10, border: 'none', padding: '0 8px', background: 'var(--bg)', boxShadow: 'var(--shadow-inset, inset 1px 1px 3px var(--neu-lo))', color: 'var(--text)', fontSize: 15 }}
                />
                kg
              </label>
            )}
            {allLogged && (isV2 ? ex.rir_target : true) && (
              <EffortPicker
                exercise={ex}
                kind={isV2 ? 'rir' : 'rpe'}
                value={effort[ex.id]}
                disabled={effortDisabled}
                onPick={(value) => onEffort(ex, value)}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}
