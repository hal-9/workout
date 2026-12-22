import { useState } from 'react';
import Dialog from './ui/Dialog.jsx';
import Button from './ui/Button.jsx';
import Chip from './ui/Chip.jsx';
import { formatMetric } from '../lib/health.js';

// Richtung steht in jedem Wort: Energie und Befinden 5 = gut, Muskelkater 5 = stark.
const SCALES = [
  ['energy', 'Energie', ['Sehr müde', 'Müde', 'Okay', 'Gut', 'Top']],
  ['soreness', 'Muskelkater', ['Keiner', 'Leicht', 'Mittel', 'Stark', 'Sehr stark']],
  ['wellbeing', 'Allgemeines Befinden', ['Schlecht', 'Mäßig', 'Okay', 'Gut', 'Sehr gut']],
];
const labelStyle = { fontSize: 13, color: 'var(--muted)', marginBottom: 8 };
const chips = { display: 'flex', gap: 8, flexWrap: 'wrap' };

/** Freiwilliger Check. Nichts ist vorausgewählt, Überspringen geht immer. */
export default function ReadinessDialog({ open, onClose, onSubmit, sleep = null }) {
  const [values, setValues] = useState({});
  const toggle = (key, v) => setValues(({ [key]: before, ...rest }) => (before === v ? rest : { ...rest, [key]: v }));

  return (
    <Dialog open={open} onClose={onClose} title="Tagesform" ariaLabel="Kurzer Check zum Training">
      <p style={{ fontSize: 14, lineHeight: 1.45, color: 'var(--muted)', margin: '0 0 18px' }}>
        Freiwillig und keine medizinische Bewertung. Du bekommst höchstens eine leichtere Variante angeboten.
        {sleep && ` Letzte Nacht ${formatMetric('sleep_min', sleep.last_min)}, sonst meist ${formatMetric('sleep_min', sleep.usual_min)}.`}
      </p>
      {SCALES.map(([key, title, labels]) => (
        <div key={key} style={{ marginBottom: 16 }}>
          <div style={labelStyle}>{title}</div>
          <div role="group" aria-label={title} style={chips}>
            {labels.map((text, i) => (
              <Chip key={text} active={values[key] === i + 1} onClick={() => toggle(key, i + 1)} ariaLabel={`${title} ${i + 1} von 5: ${text}`}>
                {i + 1} · {text}
              </Chip>
            ))}
          </div>
        </div>
      ))}
      <div style={{ marginBottom: 16 }}>
        <div style={labelStyle}>Zeit heute in Minuten</div>
        <div role="group" aria-label="Zeit heute" style={chips}>
          {[30, 45, 60, 90].map((m) => (
            <Chip key={m} active={values.time_available_min === m} onClick={() => toggle('time_available_min', m)} ariaLabel={`${m} Minuten`}>{m}</Chip>
          ))}
        </div>
      </div>
      <div style={{ marginBottom: 20 }}>
        <Chip active={Boolean(values.pain)} onClick={() => toggle('pain', true)}>Mir tut etwas weh</Chip>
      </div>
      <Button
        fullWidth
        disabled={!Object.keys(values).length}
        onClick={() => {
          onSubmit(values);
          onClose();
        }}
      >
        Übernehmen
      </Button>
      <Button variant="ghost" fullWidth onClick={onClose} style={{ marginTop: 8 }}>Überspringen</Button>
    </Dialog>
  );
}
