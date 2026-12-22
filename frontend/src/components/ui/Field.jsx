export default function Field({ label, children }) {
  return (
    <label style={{ display: 'block', marginBottom: 12 }}>
      {label && (
        <span style={{ display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 }}>
          {label}
        </span>
      )}
      {children}
    </label>
  );
}

// Eingelassenes Feld (Rolle: Wert). Inline, weil Aufrufer es per Spread erweitern.
export const fieldInputStyle = {
  width: '100%',
  minHeight: 44,
  background: 'var(--bg)',
  boxShadow: 'var(--shadow-raised)',
  border: 'none',
  color: 'var(--text)',
  borderRadius: 14,
  padding: '10px 14px',
  fontSize: 16,
};

// iOS zeichnet Auswahlfelder sonst selbst und ignoriert Höhe und Fläche.
const CHEVRON = `url("data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='#8a8090' stroke-width='2' stroke-linecap='round'><path d='M1 1l5 5 5-5'/></svg>")}")`;
export const fieldSelectStyle = {
  ...fieldInputStyle,
  appearance: 'none',
  background: `${CHEVRON} no-repeat right 14px center / 12px 8px var(--bg)`,
  paddingRight: 34,
};
