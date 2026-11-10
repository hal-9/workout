import { describe, expect, it } from 'vitest';
import {
  activeIndex,
  addRow,
  buildRows,
  editRow,
  effectiveRow,
  isExerciseDone,
  rebuildOpenRows,
  removeOpenRow,
  rowPayload,
  workoutProgress,
} from './workoutRows.js';

const press = { id: 'press', type: 'wt', sets: 3, target_reps: '8-10', default_weight_kg: 20, equipment: 'kurzhantel' };
const plank = { id: 'plank', type: 'time', sets: 2, target_seconds: 45 };
const pushup = { id: 'pushup', type: 'bw', sets: 2, target_reps: '12' };

describe('buildRows', () => {
  it('baut die Plan-Sätze mit Standardgewicht, ohne Historie leer', () => {
    const rows = buildRows(press, undefined, undefined);
    expect(rows.map((r) => [r.set_number, r.reps, r.weight_kg, r.logged])).toEqual([
      [1, '', 20, false],
      [2, '', 20, false],
      [3, '', 20, false],
    ]);
  });

  it('übernimmt das letzte Mal und wächst mit zusätzlichen Sätzen', () => {
    const prefill = [1, 2, 3, 4].map((n) => ({ set_number: n, reps: 9, weight_kg: 22.5 }));
    const rows = buildRows(press, prefill, undefined);
    expect(rows).toHaveLength(4);
    expect(rows[3]).toMatchObject({ reps: 9, weight_kg: 22.5, logged: false });
  });

  it('fortgesetzte Sätze sind erledigt und schlagen die Historie', () => {
    const rows = buildRows(press, [{ set_number: 1, reps: 9, weight_kg: 22.5 }], [{ set_number: 1, reps: 7, weight_kg: 25 }]);
    expect(rows[0]).toMatchObject({ reps: 7, weight_kg: 25, logged: true });
    expect(rows[1].logged).toBe(false);
  });

  it('leichte Version: ein Satz weniger, Gewicht auf den Geräteschritt abgerundet', () => {
    const prefill = [1, 2, 3].map((n) => ({ set_number: n, reps: 9, weight_kg: 20 }));
    const rows = buildRows(press, prefill, undefined, true);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.weight_kg)).toEqual([17.5, 17.5]);
  });

  it('leichte Version lässt schon erledigte Sätze unangetastet', () => {
    const rows = buildRows(press, undefined, [{ set_number: 1, reps: 9, weight_kg: 20 }], true);
    expect(rows[0]).toMatchObject({ weight_kg: 20, logged: true });
  });
});

describe('Wert einer Zeile', () => {
  it('leere Zeile trägt den Plan-Zielwert — auch im Payload', () => {
    const row = { set_number: 1, reps: '', weight_kg: '', duration: '' };
    expect(effectiveRow(press, row)).toMatchObject({ reps: '8', weight_kg: 20 });
    expect(rowPayload(press, row)).toMatchObject({ exercise_id: 'press', reps: 8, weight_kg: 20, duration_s: null });
    expect(rowPayload(plank, row)).toMatchObject({ reps: null, weight_kg: null, duration_s: 45 });
  });

  it('eingetragene Werte gewinnen gegen das Ziel', () => {
    const row = { set_number: 2, reps: '11', weight_kg: 25, duration: '' };
    expect(effectiveRow(press, row)).toBe(row);
    expect(rowPayload(press, row)).toMatchObject({ set_number: 2, reps: 11, weight_kg: 25 });
  });
});

describe('editRow', () => {
  it('große Zahl rechnet vom Plan-Ziel aus und gilt für folgende offene Sätze', () => {
    const out = editRow(pushup, buildRows(pushup), 0, 'big', { delta: 1 });
    expect(out.map((r) => r.reps)).toEqual(['13', '13']);
  });

  it('Dauer statt Wiederholungen bei Zeit-Übungen', () => {
    const out = editRow(plank, buildRows(plank), 0, 'big', { value: '60' });
    expect(out.map((r) => r.duration)).toEqual(['60', '60']);
  });

  it('Gewicht gilt nur für den einen Satz, nie negativ, eine Nachkommastelle', () => {
    const rows = buildRows(press);
    expect(editRow(press, rows, 1, 'weight_kg', { delta: 2.5 }).map((r) => r.weight_kg)).toEqual([20, 22.5, 20]);
    expect(editRow(press, rows, 0, 'weight_kg', { delta: -50 })[0].weight_kg).toBe(0);
    expect(editRow(press, rows, 0, 'weight_kg', { value: '21.26' })[0].weight_kg).toBe(21.3);
  });

  it('Band-Nennwert fällt bei leerer Eingabe auf den Standard zurück', () => {
    const out = editRow(pushup, buildRows(pushup), 0, 'band_kg', { value: '' });
    expect(Number(out[0].band_kg)).toBeGreaterThan(0);
  });
});

describe('Sätze hinzufügen und entfernen', () => {
  it('neuer Satz hängt hinten an', () => {
    const rows = addRow(press, buildRows(press));
    expect(rows[3]).toMatchObject({ set_number: 4, weight_kg: 20, logged: false });
  });

  it('entfernt nur offene Sätze am Ende und nummeriert neu', () => {
    const rows = buildRows(press, undefined, [{ set_number: 2, reps: 8 }]);
    expect(removeOpenRow(rows, 0)).toBe(rows); // Satz 2 dahinter ist erledigt
    expect(removeOpenRow(rows, 2).map((r) => r.set_number)).toEqual([1, 2]);
    expect(removeOpenRow([rows[0]], 0)).toHaveLength(1); // letzter Satz bleibt
  });

  it('leichte Version umschalten behält erledigte Sätze', () => {
    const prev = buildRows(press, undefined, [{ set_number: 1, reps: 9, weight_kg: 20 }]);
    const out = rebuildOpenRows(press, undefined, prev, true);
    expect(out.map((r) => [r.weight_kg, r.logged])).toEqual([[20, true], [17.5, false]]);
  });
});

describe('Fortschritt', () => {
  it('aktiver Satz ist der erste offene, sonst der letzte', () => {
    expect(activeIndex([{ logged: true }, { logged: false }, { logged: false }])).toBe(1);
    expect(activeIndex([{ logged: true }, { logged: true }])).toBe(1);
  });

  it('Übung ist erst mit allen Sätzen erledigt, ohne Sätze nie', () => {
    expect(isExerciseDone([{ logged: true }, { logged: false }])).toBe(false);
    expect(isExerciseDone([{ logged: true }])).toBe(true);
    expect(isExerciseDone([])).toBe(false);
    expect(isExerciseDone(undefined)).toBe(false);
  });

  it('zählt Sätze, erledigte Übungen und nennt die nächste offene', () => {
    const stretch = { id: 'stretch', type: 'time', sets: 1, phase: 'cooldown', target_seconds: 30 };
    const sets = {
      press: buildRows(press, undefined, [1, 2, 3].map((n) => ({ set_number: n, reps: 8 }))),
      pushup: buildRows(pushup, undefined, [{ set_number: 1, reps: 12 }]),
      stretch: buildRows(stretch),
    };
    expect(workoutProgress([press, pushup], [stretch], sets)).toMatchObject({
      totalPlannedSets: 5,
      loggedSetCount: 4,
      mainDone: false,
      cooldownDone: 0,
      doneExerciseCount: 1,
      anyExerciseLogged: true,
      nextOpenExercise: pushup,
    });
  });
});
