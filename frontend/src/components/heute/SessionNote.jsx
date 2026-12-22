import Icon from '../ui/Icon.jsx';

export default function SessionNote({ open, onOpen, value, onChange }) {
  return open ? (
    <textarea
      value={value}
      aria-label="Notiz zur Session"
      onChange={(e) => onChange(e.target.value)}
      rows={2}
      maxLength={1000}
      placeholder="Notiz zur Session (optional) — z. B. Schlaf, Schmerzen, Tagesform"
      className="neu-raised"
      style={{
        display: 'block',
        width: '100%',
        border: 'none',
        color: 'var(--text)',
        borderRadius: 16,
        padding: '12px 14px',
        fontSize: 15,
        resize: 'vertical',
        marginTop: 20,
        marginBottom: 12,
      }}
    />
  ) : (
    <button
      onClick={() => onOpen()}
      className="hx-row"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        background: 'none',
        border: 'none',
        color: 'var(--muted)',
        borderRadius: 12,
        padding: '0 8px',
        minHeight: 44,
        fontSize: 14,
        fontWeight: 500,
        cursor: 'pointer',
        marginTop: 16,
        marginBottom: 8,
      }}
    >
      <Icon name="plus" size={16} />
      Notiz zur Session
    </button>
  );
}
