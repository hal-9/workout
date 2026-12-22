import { WEEKDAYS, WEEKDAY_LABELS } from '../../lib/schedule.js';
import { hasWeekOrder } from '../../lib/weekOrder.js';
import Dialog from '../ui/Dialog.jsx';
import Icon from '../ui/Icon.jsx';

/** v1: Workout der Woche vorziehen. v2 nutzt SlotDialog mit festen Terminen. */
export default function WorkoutDialog({ open, onClose, days, selectedKey, nextDayKey, doneThisWeek, projectionByKey, isOnline, onPick, onReset }) {
  return (
    <Dialog open={open} onClose={onClose} title="Workout wechseln">
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
        Ein anderes Workout vorziehen? Die Wochenplanung und der Kalender passen sich an.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {days.map((d) => {
          const doneAt = doneThisWeek.get(d.key);
          const entry = projectionByKey.get(d.key);
          const isNext = !doneAt && d.key === nextDayKey;
          const selected = d.key === selectedKey;
          return (
            <button
              key={d.key}
              onClick={() => onPick(d)}
              disabled={!isOnline && !selected}
              aria-current={selected ? 'true' : undefined}
              className="btn"
              style={{
                textAlign: 'left',
                background: 'var(--bg)',
                border: 'none',
                // Alle erhaben, gewählt mit Primär-Ring.
                boxShadow: selected ? 'var(--shadow-selected)' : 'var(--shadow-raised)',
                borderRadius: 16,
                padding: '12px 14px',
                minHeight: 44,
                cursor: !isOnline && !selected ? 'not-allowed' : 'pointer',
                opacity: !isOnline && !selected ? 0.5 : 1,
                color: 'var(--text)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {doneAt && <Icon name="check" size={16} style={{ color: 'var(--primary)', strokeWidth: 2.4 }} />}
                <span style={{ fontWeight: 600, fontSize: 15, color: selected ? 'var(--primary)' : 'var(--text)' }}>
                  {d.name}
                </span>
                {isNext && (
                  <span
                    style={{
                      marginLeft: 'auto',
                      fontSize: 12,
                      fontWeight: 500,
                      color: 'var(--muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Als Nächstes
                  </span>
                )}
              </div>
              <div style={{ marginTop: 4, fontSize: 13, color: 'var(--muted)' }}>
                {doneAt
                  ? `Erledigt (${doneAt.toLocaleDateString('de-DE', { weekday: 'short' })})`
                  : entry?.projectedIdx != null
                    ? `Geplant: ${WEEKDAY_LABELS[WEEKDAYS[entry.projectedIdx]]}`
                    : 'Diese Woche nicht mehr'}
              </div>
            </button>
          );
        })}
      </div>
      {hasWeekOrder() && (
        <button
          onClick={onReset}
          style={{
            marginTop: 12,
            background: 'none',
            border: 'none',
            padding: 0,
            minHeight: 44,
            fontSize: 13,
            color: 'var(--muted)',
            textDecoration: 'underline',
            cursor: 'pointer',
          }}
        >
          Ursprüngliche Reihenfolge wiederherstellen
        </button>
      )}
    </Dialog>
  );
}
