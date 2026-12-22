import { describe, expect, it } from 'vitest';
import { mergeNote, noteFor } from './exerciseNotes.js';

describe('Übungsnotizen', () => {
  const notes = [
    { exercise_id: 'bank', location: '', note: 'Stufe 3' },
    { exercise_id: 'bank', location: 'hotel', note: 'Boden' },
  ];
  it('Ort gewinnt, sonst die allgemeine Notiz', () => {
    expect(noteFor(notes, 'bank', 'hotel').note).toBe('Boden');
    expect(noteFor(notes, 'bank', 'gym').note).toBe('Stufe 3');
    expect(noteFor(notes, 'bank-variante')).toBeNull();
  });
  it('ersetzt je Ort, leer löscht', () => {
    expect(mergeNote(notes, { exercise_id: 'bank', location: '', note: 'Neu' })).toHaveLength(2);
    expect(mergeNote(notes, { exercise_id: 'bank', location: '', note: '' }).map((n) => n.location)).toEqual(['hotel']);
  });
});
