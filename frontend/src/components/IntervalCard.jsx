import { useEffect, useRef, useState } from 'react';
import Button from './ui/Button.jsx';
import { formatDuration } from 'shared/duration';
import { intervalPause, intervalResume, intervalStart, intervalStop, intervalTick } from '../lib/planV2Today.js';

const SEGMENT_LABEL = { work: 'Laufen', recovery: 'Gehen', done: 'Fertig' };

/**
 * Lauf-/Geh-Intervalle eines v2-Snapshots. Zustand liegt als Endzeit vor und
 * wird nach Hintergrund/Reload daraus rekonstruiert. Jede Zustandsänderung geht
 * mit steigender seq an `onProgress` (Server verwirft ältere).
 */
export default function IntervalCard({ exercise, initial, disabled, onProgress, onFinish }) {
  const stage = exercise.interval_stage;
  const [state, setState] = useState(() => (initial ? intervalTick(stage, initial, Date.now()) : null));
  const seqRef = useRef(initial?.seq ?? 0);
  const [, force] = useState(0);
  const reportedRef = useRef(initial?.status === 'done' || initial?.status === 'aborted');

  function commit(next) {
    seqRef.current += 1;
    setState(next);
    onProgress({ ...next, seq: seqRef.current });
    if ((next.status === 'done' || next.status === 'aborted') && !reportedRef.current) {
      reportedRef.current = true;
      onFinish(next);
    }
  }

  // Sekundentakt nur solange er läuft; Segmentwechsel werden gemeldet.
  useEffect(() => {
    if (state?.status !== 'running') return undefined;
    const id = setInterval(() => {
      const next = intervalTick(stage, state, Date.now());
      if (next.segment !== state.segment || next.status !== state.status) commit(next);
      else force((n) => n + 1);
    }, 1000);
    const onVisible = () => document.visibilityState === 'visible' && force((n) => n + 1);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = state ? intervalTick(stage, state, Date.now()) : null;
  const finished = shown?.status === 'done' || shown?.status === 'aborted';
  const plan = `${stage.rounds} × ${formatDuration(stage.work_seconds)} laufen / ${formatDuration(stage.recovery_seconds)} gehen`;

  return (
    <div className="neu-raised" style={{ borderRadius: 20, padding: '14px 16px', margin: '4px 0 12px' }}>
      <div style={{ fontWeight: 600, fontSize: 16 }}>{exercise.name}</div>
      <div style={{ marginTop: 2, fontSize: 13, color: 'var(--muted)' }}>
        Stufe {stage.index + 1}/{stage.count} · {plan}
        {stage.goal_meters ? ` · Ziel ${stage.goal_meters / 1000} km` : ''}
      </div>
      {stage.index < stage.calendar_index && (
        <div style={{ marginTop: 4, fontSize: 13, color: 'var(--muted)' }}>Stufe nach Pause bewusst niedriger.</div>
      )}

      {shown && !finished && (
        <div aria-live="polite" style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 12 }}>
          <span style={{ fontSize: 40, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            {formatDuration(shown.remaining_s)}
          </span>
          <span style={{ fontSize: 15, fontWeight: 600, color: shown.segment === 'work' ? 'var(--primary)' : 'var(--text)' }}>
            {SEGMENT_LABEL[shown.segment]}
          </span>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>
            Runde {shown.round}/{stage.rounds}
            {shown.status === 'paused' ? ' · pausiert' : ''}
          </span>
        </div>
      )}
      {finished && (
        <div style={{ marginTop: 10, fontSize: 14 }}>
          {shown.status === 'done' ? 'Geschafft' : 'Abgebrochen'} · {formatDuration(shown.elapsed_s)}
          {shown.status === 'aborted' && <span style={{ color: 'var(--muted)' }}> · Stufe wird nicht bestätigt</span>}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        {!shown && (
          <Button onClick={() => commit(intervalStart(stage, Date.now()))} disabled={disabled}>
            Intervalle starten
          </Button>
        )}
        {shown?.status === 'running' && (
          <Button variant="secondary" onClick={() => commit(intervalPause(stage, state, Date.now()))}>
            Pause
          </Button>
        )}
        {shown?.status === 'paused' && (
          <Button onClick={() => commit(intervalResume(shown, Date.now()))}>Weiter</Button>
        )}
        {shown && !finished && (
          <Button variant="ghost" onClick={() => commit(intervalStop(stage, state, Date.now()))}>
            Beenden
          </Button>
        )}
      </div>
    </div>
  );
}
