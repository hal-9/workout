import { formatDuration } from 'shared/duration';
import Icon from '../ui/Icon.jsx';

const ROUND_ICON_BTN = {
  flexShrink: 0,
  width: 44,
  height: 44,
  borderRadius: '50%',
  border: 'none',
  background: 'var(--bg)',
  color: 'var(--muted)',
  display: 'grid',
  placeItems: 'center',
  cursor: 'pointer',
};

export default function CooldownList({ exercises, setsByExercise, doneCount, ready, disabled, onToggle, onDetail, onTimer }) {
  return (
    <section
      aria-label="Cooldown"
      style={{
        marginTop: 28,
        marginBottom: 12,
        opacity: ready ? 1 : 0.55,
        transition: 'opacity 240ms ease',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, padding: '0 8px' }}>
        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Cooldown</h3>
        <span style={{ fontSize: 13, color: 'var(--muted)' }}>
          {doneCount} von {exercises.length}
        </span>
      </div>
      <p style={{ margin: '2px 0 0', padding: '0 8px', fontSize: 13, color: 'var(--muted)' }}>
        {ready ? 'Ein Tap pro Dehnung.' : 'Nach dem Hauptteil dran.'}
      </p>

      {/* Name bekommt die volle Breite; Dauer und Hinweis darunter, Steuerung kompakt rechts. */}
      <ul className="hx-tray" style={{ marginTop: 12 }}>
        {exercises.map((ex) => {
          const rows = setsByExercise[ex.id] || [];
          const done = rows.some((r) => r.logged);
          const meta = [formatDuration(ex.target_seconds), ex.cue].filter(Boolean).join(' · ');
          return (
            <li key={ex.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                onClick={() => onToggle(ex)}
                disabled={disabled || !rows.length}
                aria-pressed={done}
                className="hx-row"
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  textAlign: 'left',
                  background: 'none',
                  border: 'none',
                  borderRadius: 16,
                  padding: '12px 4px 12px 8px',
                  minHeight: 44,
                  cursor: 'pointer',
                  color: 'var(--text)',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                    background: done ? 'var(--primary)' : 'var(--bg)',
                    boxShadow: done ? 'none' : 'var(--shadow-raised)',
                    color: 'var(--on-primary)',
                  }}
                >
                  {done && <Icon name="check" size={13} style={{ strokeWidth: 2.6 }} />}
                </span>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 15, fontWeight: 500, lineHeight: 1.35, hyphens: 'auto', overflowWrap: 'anywhere' }}>{ex.name}</span>
                  {meta && (
                    <span style={{ display: 'block', marginTop: 2, fontSize: 13, lineHeight: 1.4, color: 'var(--muted)' }}>
                      {meta}
                    </span>
                  )}
                </span>
              </button>
              <button
                onClick={() => onDetail(ex)}
                aria-label={`Details zu ${ex.name}`}
                className="btn btn-secondary"
                style={ROUND_ICON_BTN}
              >
                <Icon name="info" size={18} />
              </button>
              <button
                onClick={() => onTimer(ex)}
                aria-label={`Halte-Timer für ${ex.name}`}
                className="btn btn-secondary"
                style={ROUND_ICON_BTN}
              >
                <Icon name="timer" size={18} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
