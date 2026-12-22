import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parsePlan,
  planSlots,
  resolveSession,
  localDateOf,
  trainingWeek,
  planPhaseAt,
  checkpointDates,
  dayNumber,
  isoFromDayNumber,
  addDays,
  intervalStageIndex,
} from 'shared';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureText = fs.readFileSync(path.join(here, 'fixtures/foundation.v2.json'), 'utf8');
const corpus = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/planV2Corpus.json'), 'utf8')).cases;
const fixture = () => JSON.parse(fixtureText);

function mutate(plan, dotted, value) {
  const keys = dotted.split('.');
  let at = plan;
  for (const k of keys.slice(0, -1)) at = at[/^\d+$/.test(k) ? Number(k) : k];
  const last = keys[keys.length - 1];
  at[/^\d+$/.test(last) && Array.isArray(at) ? Number(last) : last] = value;
  return plan;
}

describe('v2 Vertrag', () => {
  it('Golden Fixture ist gültig und bleibt unverändert (tiefer Vergleich)', () => {
    const result = parsePlan(fixture());
    expect(result.success).toBe(true);
    expect(result.version).toBe(2);
    expect(result.data).toEqual(JSON.parse(fixtureText));
  });

  it.each(corpus.map((c) => [c.path, c.value, c.valid]))('Korpus %s = %j → gültig: %s', (p, value, valid) => {
    const result = parsePlan(mutate(fixture(), p, value));
    expect(result.success).toBe(valid);
    if (!valid) {
      expect(result.issues.length).toBeGreaterThan(0);
      for (const issue of result.issues) {
        expect(Array.isArray(issue.path)).toBe(true);
        expect(issue.message).toMatch(/\S/);
      }
    }
  });

  it('unbekannte Version wird abgelehnt, ohne v1 zu bemühen', () => {
    expect(parsePlan({ schema_version: '2' }).success).toBe(false);
    expect(parsePlan({ ...fixture(), schema_version: 99 }).issues[0].path).toEqual(['schema_version']);
  });

  it('v1 mit v2-Feldern ist kein stilles Downgrade', () => {
    const v1 = {
      schema_version: 1,
      name: 'x',
      start_date: '2026-12-28',
      days: [{ key: 'a', name: 'A', focus: '', exercises: [{ id: 'a', name: 'A', muscle: 'M', type: 'bw', sets: 1, target_reps: '5', target_seconds: null, default_weight_kg: null, cue: '', video_query: '' }] }],
    };
    const result = parsePlan(v1);
    expect(result.success).toBe(false);
    expect(result.issues[0].message).toMatch(/schema_version 2/);
    delete v1.start_date;
    expect(parsePlan(v1).success).toBe(true);
  });

  it('Fehlerpfad und deutsche Meldung bei unbekanntem Feld', () => {
    const result = parsePlan(mutate(fixture(), 'days.0.exercises.0.extra', 1));
    expect(result.issues[0]).toMatchObject({ path: ['days', 0, 'exercises', 0], message: 'Unbekanntes Feld: extra' });
  });
});

describe('v2 Kalender', () => {
  const plan = fixture();

  it('48 Termine, erste 28./29./31.12. und 02.01., Woche 2 ab 04.01.', () => {
    const slots = planSlots(plan);
    expect(slots).toHaveLength(48);
    expect(slots.slice(0, 4).map((s) => s.date)).toEqual(['2026-12-28', '2026-12-29', '2026-12-31', '2027-01-02']);
    expect(slots[4]).toMatchObject({ date: '2027-01-04', week: 2, day_key: 'kraft' });
    expect(slots[47]).toMatchObject({ date: '2027-03-20', week: 12, day_key: 'athletik' });
    expect(slots.find((s) => s.week === 12).date).toBe('2027-03-15');
  });

  it('lokales Datum aus Instant + IANA-Zone: 27.12. 23:00 UTC ist der erste Plantag', () => {
    expect(localDateOf(Date.parse('2026-12-27T22:59:59Z'), 'Europe/Berlin')).toBe('2026-12-27');
    expect(localDateOf(Date.parse('2026-12-27T23:00:00Z'), 'Europe/Berlin')).toBe('2026-12-28');
    expect(planPhaseAt(plan, '2026-12-27')).toEqual({ status: 'before', week: null, days_until_start: 1 });
    expect(planPhaseAt(plan, '2026-12-28')).toMatchObject({ status: 'running', week: 1 });
  });

  it('Jahreswechsel, 04.01. und Ende 20.–22.03.', () => {
    expect(trainingWeek(plan, '2026-12-31')).toBe(1);
    expect(trainingWeek(plan, '2027-01-03')).toBe(1);
    expect(trainingWeek(plan, '2027-01-04')).toBe(2);
    expect(trainingWeek(plan, '2027-03-20')).toBe(12);
    expect(trainingWeek(plan, '2027-03-21')).toBe(12);
    expect(trainingWeek(plan, '2027-03-22')).toBe(null);
    expect(planPhaseAt(plan, '2027-03-22').status).toBe('finished');
  });

  it('Checkpoints am Ende von Woche 4, 8, 12', () => {
    expect(checkpointDates(plan).map((c) => c.date)).toEqual(['2027-01-24', '2027-02-21', '2027-03-21']);
  });

  it('Plan über die Sommerzeitgrenze: Tage zählen nach Kalender, nicht nach Stunden', () => {
    const dst = { ...plan, start_date: '2027-03-22', weeks: 2, blocks: [{ first: 1, last: 2, rir: [2, 3], set_cap: null, review: false }] };
    // 28.03.2027 ist der Umstellungstag (23 Stunden).
    expect(localDateOf(Date.parse('2027-03-28T22:30:00Z'), 'Europe/Berlin')).toBe('2027-03-29');
    expect(trainingWeek(dst, '2027-03-28')).toBe(1);
    expect(trainingWeek(dst, '2027-03-29')).toBe(2);
    expect(planSlots(dst).filter((s) => s.week === 2)[0].date).toBe('2027-03-29');
    expect(localDateOf(Date.parse('2027-10-30T22:30:00Z'), 'Europe/Berlin')).toBe('2027-10-31');
  });

  it('Tagesnummern laufen in beide Richtungen', () => {
    for (const iso of ['1970-01-01', '2000-02-29', '2026-12-28', '2027-03-21', '2100-03-01']) {
      expect(isoFromDayNumber(dayNumber(iso))).toBe(iso);
    }
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayNumber('1970-01-02')).toBe(1);
  });
});

describe('resolveSession', () => {
  const plan = fixture();
  const slots = planSlots(plan);

  it('144 Auflösungen wie die Referenz', () => {
    for (const { date, week, day_key } of slots) {
      for (const mode of ['normal', 'light', 'short']) {
        const s = resolveSession(plan, { scheduledDate: date, dayKey: day_key, mode });
        expect(s.exercises.length).toBeGreaterThan(0);
        if (mode === 'short') expect(s.exercises).toHaveLength(5);
        if (mode === 'light') expect(s.exercises.every((e) => e.interval !== 'samstag')).toBe(true);
        if (mode !== 'short' && week <= 2) expect(s.exercises.every((e) => e.sets <= 2)).toBe(true);
      }
    }
  });

  it('Montag Woche 1 zwei statt drei Sätze, Woche 3 drei; Zeitblöcke und 1-Satz-Übungen bleiben', () => {
    const w1 = resolveSession(plan, { scheduledDate: '2026-12-28', dayKey: 'kraft' });
    expect(w1.exercises[1]).toMatchObject({ id: 'liegestuetz-a', sets: 2, rir_target: [3, 4] });
    expect(w1.exercises[0]).toMatchObject({ id: 'gehen-a', sets: 1, rir_target: null });
    const w3 = resolveSession(plan, { scheduledDate: '2027-01-11', dayKey: 'kraft' });
    expect(w3.exercises[1].sets).toBe(3);
    expect(w3.exercises[1].rir_target).toEqual([2, 3]);
    expect(w3.exercises.find((e) => e.id === 'dead-bug').sets).toBe(2);
  });

  it('Dienstag: 5×240/120, Woche 3 4×360/90, Woche 5 3×540/60, Woche 7 ohne Gehphase', () => {
    const stage = (date) => resolveSession(plan, { scheduledDate: date, dayKey: 'ausdauer' }).exercises[1];
    expect(stage('2026-12-29').interval_stage).toMatchObject({ rounds: 5, work_seconds: 240, recovery_seconds: 120 });
    expect(stage('2026-12-29').target_seconds).toBe(1800);
    expect(stage('2027-01-12').interval_stage).toMatchObject({ rounds: 4, work_seconds: 360, recovery_seconds: 90 });
    expect(stage('2027-01-26').interval_stage).toMatchObject({ rounds: 3, work_seconds: 540, recovery_seconds: 60 });
    expect(stage('2027-02-09').interval_stage).toMatchObject({ rounds: 1, recovery_seconds: 0, work_seconds: 1200 });
    const tuesday = resolveSession(plan, { scheduledDate: '2026-12-29', dayKey: 'ausdauer' });
    const treadmill = tuesday.exercises.filter((e) => e.type === 'cardio').reduce((s, e) => s + e.target_seconds, 0);
    expect(treadmill).toBe(40 * 60);
    // Auslaufen bleibt vor der Mobilität.
    expect(tuesday.exercises.map((e) => e.id).slice(0, 4)).toEqual(['einlaufen', 'laufen', 'auslaufen', 'balance']);
    const sat = (w) => resolveSession(plan, { scheduledDate: addDays('2027-01-02', (w - 1) * 7), dayKey: 'athletik' }).exercises.at(-1);
    expect([1, 5, 9].map((w) => sat(w).target_seconds)).toEqual([900, 1080, 1200]);
  });

  it('Werte wie check.py: ausdauer Woche 1,3,5,7,9,11', () => {
    const at = (w) => resolveSession(plan, { scheduledDate: addDays('2026-12-29', (w - 1) * 7), dayKey: 'ausdauer' }).exercises[1].target_seconds;
    expect([1, 3, 5, 7, 9, 11].map(at)).toEqual([1800, 1800, 1800, 1200, 1500, 1800]);
  });

  it('Stufe: höchstens eine über der bestätigten, „wiederholen“ bleibt, Arbeitszeit wählbar', () => {
    expect(intervalStageIndex(plan, 'lauf', 9, {})).toBe(4);
    expect(intervalStageIndex(plan, 'lauf', 9, { interval_stages: { lauf: 1 } })).toBe(2);
    expect(intervalStageIndex(plan, 'lauf', 9, { interval_stages: { lauf: 1 }, repeat_stage: ['lauf'] })).toBe(1);
    expect(intervalStageIndex(plan, 'lauf', 1, { interval_stages: { lauf: 3 } })).toBe(0);
    const s = resolveSession(plan, {
      scheduledDate: '2027-02-09',
      dayKey: 'ausdauer',
      state: { interval_work: { lauf: 1500 } },
    }).exercises[1];
    expect(s.interval_stage.work_seconds).toBe(1500);
    expect(s.target_seconds).toBe(1500);
    const capped = resolveSession(plan, { scheduledDate: '2027-02-09', dayKey: 'ausdauer', state: { interval_work: { lauf: 9999 } } });
    expect(capped.exercises[1].interval_stage.work_seconds).toBe(1200);
  });

  it('Samstag light ohne Intervalle, Sätze −1 und RIR 3–4; kein zweiter Gewichtsabzug', () => {
    const light = resolveSession(plan, { scheduledDate: '2027-01-16', dayKey: 'athletik', mode: 'light' });
    expect(light.exercises.some((e) => e.rule === 'interval')).toBe(false);
    const split = light.exercises.find((e) => e.id === 'split');
    expect(split).toMatchObject({ sets: 2, rir_target: [3, 4] });
    expect(light.exercises.find((e) => e.id === 'hammer').default_weight_kg).toBe(7.5);
    // Dienstag light behält den Lauf.
    expect(resolveSession(plan, { scheduledDate: '2027-01-12', dayKey: 'ausdauer', mode: 'light' }).exercises[1].id).toBe('laufen');
  });

  it('Dienstag short: fünf eigene Vorgaben unverändert, Slot bleibt ausdauer', () => {
    const s = resolveSession(plan, { scheduledDate: '2026-12-29', dayKey: 'ausdauer', mode: 'short' });
    expect(s.day_key).toBe('ausdauer');
    expect(s.day.source_key).toBe('ersatz');
    expect(s.exercises.map((e) => e.id)).toEqual(plan.short_day.exercises.map((e) => e.id));
    expect(s.exercises.map((e) => e.sets)).toEqual(plan.short_day.exercises.map((e) => e.sets));
  });

  it('Donnerstag Bandzug: Kopie der Vorlage, Slot-ID des Originals getrennt', () => {
    const s = resolveSession(plan, { scheduledDate: '2026-12-31', dayKey: 'ruecken', state: { alternatives: ['klimmzug-b'] } });
    const band = s.exercises[1];
    expect(band).toMatchObject({ id: 'bandzug', slot_id: 'klimmzug-b', variant_of: 'klimmzug-b', sets: 2 });
    const normal = resolveSession(plan, { scheduledDate: '2026-12-31', dayKey: 'ruecken' });
    expect(normal.exercises[1]).toMatchObject({ id: 'klimmzug-b', slot_id: 'klimmzug-b', variant_of: null, planned_alternative: 'bandzug' });
    // Vorlage selbst bleibt unverändert.
    expect(plan.alternatives[0].sets).toBe(3);
  });

  it('Tragen: Zeitvorgabe und Last aus timed_targets, Startgewicht null', () => {
    const s = resolveSession(plan, { scheduledDate: '2027-01-02', dayKey: 'athletik' });
    const koffer = s.exercises.find((e) => e.id === 'koffer');
    expect(koffer).toMatchObject({ default_weight_kg: null, target_seconds: 30, unilateral: true, timed: { max_seconds: 45, weight_kg: 10 } });
  });

  it('außerhalb des Zeitraums oder unbekannter Tag → null', () => {
    expect(resolveSession(plan, { scheduledDate: '2026-12-27', dayKey: 'kraft' })).toBe(null);
    expect(resolveSession(plan, { scheduledDate: '2027-03-22', dayKey: 'kraft' })).toBe(null);
    expect(resolveSession(plan, { scheduledDate: '2026-12-28', dayKey: 'ersatz' })).toBe(null);
  });
});
