import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { playTick } from '../lib/workoutSounds.js';

const DRUM_STEP_PX = 40;
const DRUM_MAX_FLICK_STEPS = 8;

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

// Deutsche Dezimalschreibweise: 22.5 → „22,5"
export const fmtNum = (v) => String(Math.round((Number(v) || 0) * 100) / 100).replace('.', ',');

function rubberBand(overshoot, dim) {
  const c = 0.55;
  const abs = Math.abs(overshoot);
  return Math.sign(overshoot) * ((abs * dim * c) / (dim + c * abs));
}

function stepFeedback() {
  playTick();
  try {
    navigator.vibrate?.(4);
  } catch {
    /* nicht unterstützt */
  }
}

// Trommel wie ein iOS-Picker: kleiner oben, größer unten. Die Zahlen folgen dem
// Finger 1:1 (ein Schritt = DRUM_STEP_PX) und werden zum Rand hin kleiner und
// blasser. Schwung wird hochgerechnet, Loslassen rastet weich ein. Antippen
// eines Nachbarn rollt zu ihm, Antippen der Mitte öffnet die direkte Eingabe.
const DRUM_SLOTS = [-2, -1, 0, 1, 2];

export function Drum({ value, step, min, unit, ariaUnit, ariaLabel, nudge, editor, onChange, onEdit }) {
  const rootRef = useRef(null);
  const itemRefs = useRef([]);
  const dragRef = useRef(null);
  const offsetRef = useRef(0);
  const pendingRef = useRef(null);
  const rafRef = useRef(0);
  const suppressClickUntil = useRef(0);
  // Wert, den die DOM-Zahlen gerade zeigen, vs. den wir schon gemeldet haben.
  // Beim Ziehen kommt das Re-Render einen Frame zu spät — ohne Ausgleich sprang
  // die alte Zahl kurz an die neue Stelle (Zahl „zuckt" hin und her).
  const shownRef = useRef(value);
  const sentRef = useRef(value);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const display = fmtNum(value);
  const numSize = display.length > 4 ? 40 : display.length > 3 ? 48 : 60;

  // Position, Größe und Deckkraft jeder Zahl aus ihrem Abstand zur Mitte.
  function setOffset(px) {
    offsetRef.current = px;
    const lag = ((sentRef.current - shownRef.current) / step) * DRUM_STEP_PX;
    DRUM_SLOTS.forEach((k, i) => {
      const el = itemRefs.current[i];
      if (!el) return;
      const y = k * DRUM_STEP_PX + px - lag;
      const d = Math.abs(y) / DRUM_STEP_PX;
      const scale = 1 - 0.58 * Math.min(d, 1);
      const opacity = d < 1 ? 1 - 0.8 * d : Math.max(0, 0.2 * (1.6 - d) / 0.6);
      el.style.transform = `translateY(calc(-50% + ${y}px)) scale(${scale})`;
      el.style.opacity = opacity;
      // Einheit nur an der Mitte; blendet aus, bevor die Nachbarzahl übernimmt.
      el.lastChild.style.opacity = Math.max(0, 1 - 2 * d);
    });
  }

  // Nach jedem Render neu anlegen; nach Tippen/Taste vom alten Platz aus einrollen.
  useLayoutEffect(() => {
    shownRef.current = value;
    sentRef.current = value;
    if (pendingRef.current != null) {
      const from = pendingRef.current;
      pendingRef.current = null;
      setOffset(from);
      settle();
    } else {
      setOffset(offsetRef.current);
    }
  });

  // Kritisch gedämpft zurück auf 0, vom aktuellen Stand aus (unterbrechbar).
  function settle() {
    cancelAnimationFrame(rafRef.current);
    const from = offsetRef.current;
    if (!from || prefersReducedMotion()) {
      setOffset(0);
      return;
    }
    const t0 = performance.now();
    const omega = 22; // nach ~380 ms in Ruhe
    const frame = (now) => {
      const t = (now - t0) / 1000;
      if (t >= 0.38) {
        setOffset(0);
        return;
      }
      setOffset(from * (1 + omega * t) * Math.exp(-omega * t));
      rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);
  }

  // Einzelschritt (Tippen, Tastatur) mit Untergrenze — rollt sichtbar dorthin.
  function bump(delta) {
    const next = delta < 0 ? Math.max(Math.min(value, min), value + delta) : value + delta;
    if (next === value) return;
    cancelAnimationFrame(rafRef.current);
    pendingRef.current = offsetRef.current + ((next - value) / step) * DRUM_STEP_PX;
    sentRef.current = next;
    onChange(next - value);
  }

  // Ziehen: Schritte relativ zum Start, nach oben geht nur die Differenz.
  function applySteps(d, steps) {
    const diff = steps - d.applied;
    if (!diff) return;
    d.applied = steps;
    sentRef.current += diff * step;
    onChange(diff * step);
    stepFeedback();
  }

  function handlePointerDown(e) {
    if (editor || e.button !== 0) return;
    cancelAnimationFrame(rafRef.current);
    pendingRef.current = null;
    const startOffset = offsetRef.current;
    dragRef.current = {
      id: e.pointerId,
      yStart: e.clientY,
      y0: e.clientY - startOffset,
      // Nicht unter die Untergrenze; liegt der Wert schon darunter, nicht hochzwingen.
      minSteps: Math.min(0, Math.ceil((min - value) / step - 1e-9)),
      applied: 0,
      active: false,
      samples: [{ y: e.clientY, t: e.timeStamp }],
    };
  }

  function handlePointerMove(e) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.id) return;
    if (!d.active) {
      // Erst ab ~8px ist es ein Ziehen — sonst bleibt es ein Tippen.
      if (Math.abs(e.clientY - d.yStart) < 8) return;
      d.active = true;
      // Kann werfen, wenn iOS den Touch schon abgebrochen hat — dann ohne Capture weiter.
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        /* Pointer nicht mehr aktiv */
      }
    }
    const dy = e.clientY - d.y0;
    const raw = Math.round(-dy / DRUM_STEP_PX);
    const steps = Math.max(d.minSteps, raw);
    applySteps(d, steps);
    if (!prefersReducedMotion()) {
      const rest = dy + steps * DRUM_STEP_PX;
      setOffset(raw < d.minSteps ? rubberBand(rest, DRUM_STEP_PX * 2) : rest);
    }
    d.samples.push({ y: e.clientY, t: e.timeStamp });
    if (d.samples.length > 6) d.samples.shift();
  }

  function handlePointerEnd(e) {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.id) return;
    dragRef.current = null;
    if (!d.active) return;
    if (e.type === 'pointerup') {
      // Schwung hochrechnen (Apples Formel, Verzögerung 0.998), gedeckelt.
      const recent = d.samples.filter((s) => e.timeStamp - s.t < 100);
      const first = recent[0] ?? d.samples[0];
      const dt = e.timeStamp - first.t;
      const v = dt > 0 ? ((e.clientY - first.y) / dt) * 1000 : 0; // px/s
      const projected = ((v / 1000) * 0.998) / (1 - 0.998);
      const flick = Math.max(-DRUM_MAX_FLICK_STEPS, Math.min(DRUM_MAX_FLICK_STEPS, Math.round(-projected / DRUM_STEP_PX)));
      if (Math.abs(v) > 300 && flick) {
        const before = d.applied;
        applySteps(d, Math.max(d.minSteps, d.applied + flick));
        // Die letzten Schritte sichtbar auslaufen lassen (max. zwei Zeilen).
        const moved = Math.max(-2, Math.min(2, d.applied - before));
        if (moved) pendingRef.current = offsetRef.current + moved * DRUM_STEP_PX;
      }
    }
    suppressClickUntil.current = performance.now() + 400;
    if (pendingRef.current == null) settle();
  }

  // Tippen: obere/untere Zeile rollt einen Schritt, Mitte öffnet die Eingabe.
  function handleClick(e) {
    if (editor || performance.now() < suppressClickUntil.current) return;
    const box = rootRef.current.getBoundingClientRect();
    const y = e.clientY - (box.top + box.height / 2);
    if (y < -DRUM_STEP_PX / 2) bump(-step);
    else if (y > DRUM_STEP_PX / 2) bump(step);
    else onEdit();
  }

  function handleKeyDown(e) {
    if (e.target !== e.currentTarget) return;
    const map = { ArrowUp: step, ArrowDown: -step, PageUp: step * 5, PageDown: -step * 5 };
    if (map[e.key] != null) {
      e.preventDefault();
      bump(map[e.key]);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onEdit();
    }
  }

  return (
    <div
      ref={rootRef}
      className={`fx-drum${nudge ? ' is-nudge' : ''}`}
      role="spinbutton"
      tabIndex={editor ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuetext={`${display} ${ariaUnit}`}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onClick={handleClick}
    >
      {editor ? (
        <div className="fx-edit">{editor}</div>
      ) : (
        <div className="fx-strip" aria-hidden="true">
          {DRUM_SLOTS.map((k, i) => {
            const v = value + k * step;
            return (
              <span key={k} ref={(el) => (itemRefs.current[i] = el)} className="fx-num" style={{ fontSize: numSize }}>
                {v >= min - 1e-9 ? fmtNum(v) : ''}
                <span className="fx-unit">{unit}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Direkte Eingabe: der Entwurf lebt lokal, damit halb getippte Werte
// ("1" auf dem Weg zu "12") nicht sofort in den Satz wandern.
export function NumberEditor({ value, ariaLabel, onCommit, onDone }) {
  // Leerer Entwurf + Platzhalter statt Select-All: Tippen ersetzt den Wert,
  // ohne dass iOS eine Textmarkierung mit Griffen über die Zahl legt.
  const [draft, setDraft] = useState('');
  const inputRef = useRef(null);
  const lastValue = useRef(value);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Nur eine echte Wertänderung schreibt in den Entwurf — sonst wäre der
  // leere Startzustand nach dem ersten Effect-Lauf wieder überschrieben.
  useEffect(() => {
    if (value === lastValue.current) return;
    lastValue.current = value;
    setDraft(String(value ?? ''));
  }, [value]);

  function commit() {
    const parsed = Number(String(draft).replace(',', '.'));
    if (Number.isFinite(parsed) && String(draft).trim() !== '') onCommit(parsed);
    else setDraft('');
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter') {
      commit();
      onDone();
    } else if (e.key === 'Escape') {
      setDraft('');
      onDone();
    }
  }

  const placeholder = fmtNum(value);
  const shown = draft === '' ? placeholder : draft;
  const fontSize = shown.length > 4 ? 40 : shown.length > 3 ? 48 : 60;

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      className="number-editor-input"
      style={{
        width: Math.max(72, Math.ceil(shown.length * fontSize * 0.62)),
        maxWidth: '100%',
        height: 63,
        background: 'none',
        border: 'none',
        borderBottom: '2px solid var(--primary)',
        borderRadius: 0,
        padding: 0,
        textAlign: 'center',
        fontFamily: 'var(--font-display)',
        fontWeight: 600,
        fontSize,
        lineHeight: 1.05,
        letterSpacing: '-0.02em',
        color: 'var(--text)',
        caretColor: 'var(--primary)',
        outline: 'none',
      }}
    />
  );
}
