import { useState } from 'react';
import { noteFor, useExerciseNotes } from '../lib/exerciseNotes.js';
import Button from './ui/Button.jsx';
import { fieldInputStyle } from './ui/Field.jsx';

/** Private Notiz zur Übung: Geräteeinstellung, Griff, Sitzhöhe. */
export default function ExerciseNote({ exerciseId, revisionGroup, location = '' }) {
  const { notes, save } = useExerciseNotes(revisionGroup);
  const current = noteFor(notes, exerciseId, location)?.note ?? '';
  const [draft, setDraft] = useState(null);

  if (draft == null) {
    return (
      <div style={{ marginTop: 14 }}>
        {current && <p style={{ margin: '0 0 8px', fontSize: 15, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{current}</p>}
        <Button variant="secondary" fullWidth onClick={() => setDraft(current)}>
          {current ? 'Notiz bearbeiten' : 'Notiz oder Geräteeinstellung'}
        </Button>
      </div>
    );
  }
  return (
    <form
      style={{ marginTop: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        save(exerciseId, draft, location);
        setDraft(null);
      }}
    >
      <label style={{ display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 6 }} htmlFor="exercise-note">
        Notiz (nur für dich, max. 1000 Zeichen)
      </label>
      <textarea
        id="exercise-note"
        autoFocus
        rows={3}
        maxLength={1000}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        style={{ ...fieldInputStyle, resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
        <Button type="submit" style={{ flex: 1 }}>Speichern</Button>
        <Button variant="secondary" onClick={() => setDraft(null)} style={{ flex: 1 }}>Abbrechen</Button>
      </div>
    </form>
  );
}
