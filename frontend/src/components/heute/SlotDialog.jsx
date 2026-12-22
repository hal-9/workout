import Dialog from '../ui/Dialog.jsx';
import Icon from '../ui/Icon.jsx';
import { V2_MODE_LABELS, formatDay, formatMinutes } from '../../lib/planV2Today.js';

/** Termin der laufenden Woche wählen: vorziehen oder nachholen. */
export default function SlotDialog({ open, onClose, slots, selected, locked, onPick }) {
  return (
    <Dialog open={open} onClose={onClose} title="Termin wählen">
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)' }}>
        Vorziehen oder nachholen innerhalb dieser Woche. Der Kalender bleibt, wie er ist.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {slots.map((s) => {
          const isSelected = selected?.date === s.date && selected?.day_key === s.day_key;
          const blocked = !isSelected && (locked || s.status === 'paused');
          return (
            <button
              key={`${s.date}-${s.day_key}`}
              onClick={() => onPick(s)}
              disabled={blocked}
              aria-current={isSelected ? 'true' : undefined}
              className="btn"
              style={{
                textAlign: 'left',
                background: 'var(--bg)',
                border: 'none',
                boxShadow: isSelected ? 'var(--shadow-selected)' : 'var(--shadow-raised)',
                borderRadius: 16,
                padding: '12px 14px',
                minHeight: 44,
                opacity: blocked ? 0.5 : 1,
                color: 'var(--text)',
                cursor: blocked ? 'not-allowed' : 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {s.status === 'done' && <Icon name="check" size={16} style={{ color: 'var(--primary)', strokeWidth: 2.4 }} />}
                <span style={{ fontWeight: 600, fontSize: 15, color: isSelected ? 'var(--primary)' : 'var(--text)' }}>{s.name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{formatDay(s.date)}</span>
              </div>
              <div style={{ marginTop: 4, fontSize: 13, color: 'var(--muted)' }}>
                {s.status === 'done'
                  ? `Erledigt${s.mode && s.mode !== 'normal' ? ` (${V2_MODE_LABELS[s.mode].toLowerCase()})` : ''}`
                  : s.status === 'active'
                    ? 'Läuft'
                    : s.status === 'paused'
                      ? 'Pausiert'
                    : [s.focus, formatMinutes(s.minutes)].filter(Boolean).join(' · ')}
              </div>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
