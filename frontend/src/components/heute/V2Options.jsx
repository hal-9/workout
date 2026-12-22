import { V2_MODE_LABELS } from '../../lib/planV2Today.js';

const CHIP = (active) => ({
  minHeight: 44,
  padding: '0 14px',
  borderRadius: 999,
  border: 'none',
  background: active ? 'var(--primary)' : 'var(--bg)',
  color: active ? 'var(--on-primary)' : 'var(--text)',
  boxShadow: active ? 'none' : 'var(--shadow-raised)',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
});

// Modus und geplante Varianten — nur vor dem ersten Satz änderbar, nie Auto-Start.
export default function V2Options({ mode, locked, offline, exercises, plan, onChange }) {
  const withAlternative = exercises.filter((e) => e.planned_alternative);
  if (locked) {
    return mode === 'normal' ? null : (
      <div style={{ marginTop: 10, fontSize: 14, color: 'var(--muted)' }}>Modus: {V2_MODE_LABELS[mode]}</div>
    );
  }
  const chosen = withAlternative.filter((e) => e.variant_of).map((e) => e.slot_id);
  return (
    <div style={{ marginTop: 14 }}>
      <div role="group" aria-label="Modus" style={{ display: 'flex', gap: 8 }}>
        {Object.entries(V2_MODE_LABELS).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            disabled={offline}
            onClick={() => mode !== key && onChange({ mode: key })}
            style={CHIP(mode === key)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'light' && (
        <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>−1 Satz, RIR 3–4, ohne harte Intervalle. Zählt als Termin.</div>
      )}
      {mode === 'short' && (
        <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>Kurzprogramm, 15–20 min. Zählt als Termin.</div>
      )}
      {mode !== 'short' &&
        withAlternative.map((e) => {
          const alt = plan.alternatives?.find((a) => a.id === e.planned_alternative);
          const original = plan.days.flatMap((d) => d.exercises).find((x) => x.id === e.slot_id);
          const on = Boolean(e.variant_of);
          return (
            <button
              key={e.slot_id}
              type="button"
              aria-pressed={on}
              disabled={offline}
              onClick={() =>
                onChange({ alternatives: on ? chosen.filter((id) => id !== e.slot_id) : [...chosen, e.slot_id] })
              }
              style={{ ...CHIP(on), marginTop: 10, fontWeight: 500 }}
            >
              {on ? `${e.name} statt ${original?.name ?? 'Original'}` : `Alternative: ${alt?.name ?? e.planned_alternative}`}
            </button>
          );
        })}
    </div>
  );
}
