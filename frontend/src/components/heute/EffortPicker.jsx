import { RIR_VALUES, rirLabel } from '../../lib/planV2Today.js';

const RPE_VALUES = [6, 7, 8, 9, 10];

/** Anstrengung nach der Übung: v2 fragt die Reserve (RIR, null = unbekannt), v1 RPE. */
export default function EffortPicker({ exercise, kind, value, disabled, onPick }) {
  const isRir = kind === 'rir';
  const options = isRir ? [...RIR_VALUES, null] : RPE_VALUES;
  const ariaFor = (v) =>
    !isRir ? `Anstrengung ${v} von 10` : v == null ? 'Reserve unbekannt' : `Reserve ${v} Wiederholungen`;
  return (
    <div
      role="group"
      aria-label={`${isRir ? 'Reserve (RIR)' : 'Anstrengung'} für ${exercise.name}`}
      style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px 14px 36px', flexWrap: isRir ? 'wrap' : undefined }}
    >
      <span style={{ fontSize: 13, color: 'var(--muted)', marginRight: 4, width: isRir ? '100%' : undefined }}>
        {isRir ? `Wdh. im Tank? ${rirLabel(exercise.rir_target)}` : 'Anstrengung'}
      </span>
      {options.map((v) => {
        const active = value !== undefined && value === v;
        return (
          <button
            key={v ?? 'unknown'}
            type="button"
            onClick={() => onPick(v)}
            disabled={disabled}
            aria-pressed={active}
            aria-label={ariaFor(v)}
            className="btn"
            style={{
              // Eine Zeile: Kreise schrumpfen mit, statt umzubrechen.
              flex: '1 1 0',
              minWidth: 0,
              maxWidth: 44,
              aspectRatio: '1',
              padding: 0,
              borderRadius: '50%',
              border: 'none',
              background: active ? 'var(--primary)' : 'var(--bg)',
              boxShadow: 'var(--shadow-raised)',
              color: active ? 'var(--on-primary)' : 'var(--text)',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {v ?? '?'}
          </button>
        );
      })}
    </div>
  );
}
