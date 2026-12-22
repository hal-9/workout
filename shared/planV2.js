import { z } from 'zod';
import { EQUIPMENT_KEYS, MUSCLE_ZONES } from './muscles.js';

// Plan-Schema Version 2 („Foundation"-Profil): strikt und rekursiv. Anders als
// v1 (strip) wird hier nichts still entfernt — unbekannte Felder, fehlende
// Pflichtfelder und widersprüchliche Typen lehnen den ganzen Plan ab. Die
// fachlichen Regeln (Referenzen, Blöcke, Intervalle, Lasten) folgen der
// Referenz check.py aus dem Handover.

export const ID_PATTERN = /^[a-z]+(-[a-z]+)*$/;
export const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const V2_PHASES = ['warmup', 'main', 'conditioning', 'mobility', 'cooldown'];
export const V2_RULES = ['fixed', 'double', 'reps', 'assistance', 'power', 'hold', 'carry', 'interval'];
export const V2_TYPES = ['wt', 'bw', 'time', 'cardio'];
export const LOAD_UNITS = ['per_hand', 'single'];
export const V2_TIMEZONE = 'Europe/Berlin';
export const V2_MODES = ['normal', 'light', 'short'];

// Erlaubte Übungstypen je Regel (check.py).
export const RULE_TYPES = {
  double: ['wt'],
  reps: ['bw'],
  carry: ['time'],
  hold: ['time'],
  assistance: ['bw'],
  interval: ['cardio'],
  power: ['bw'],
  fixed: ['wt', 'time', 'cardio', 'bw'],
};

// Regeln mit RIR-Ziel (Wiederholungs-Übungen mit echter Anstrengung).
export const RIR_RULES = ['double', 'reps', 'assistance'];

// Obergrenzen gegen übergroße Uploads (Sammlungen und Zahlen).
export const LIMITS = {
  days: 7,
  exercisesPerDay: 40,
  alternatives: 40,
  blocks: 52,
  intervals: 10,
  stages: 52,
  timedTargets: 100,
  checkpoints: 52,
  dumbbells: 30,
  text: 500,
};

const MAX_INT = 86400;
const ACCEPTED_TOP_LEVEL_V2_ONLY = [
  'start_date', 'timezone', 'weeks', 'short_day', 'alternatives', 'blocks',
  'intervals', 'timed_targets', 'checkpoints', 'dumbbells_kg',
];

const idSchema = z.string().regex(ID_PATTERN, 'nur Kleinbuchstaben a–z und einzelne Bindestriche');
const text = z.string().max(LIMITS.text).regex(/\S/, 'darf nicht leer sein');
const intIn = (min, max) => z.number().int().min(min).max(max);
const zone = z.enum(MUSCLE_ZONES);

const zonesSchema = z
  .object({
    primary: z.array(zone).min(1).max(MUSCLE_ZONES.length),
    secondary: z.array(zone).max(MUSCLE_ZONES.length),
  })
  .strict();

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export const exerciseV2Schema = z
  .object({
    id: idSchema,
    name: text,
    muscle: text,
    type: z.enum(V2_TYPES),
    sets: intIn(1, 20),
    target_reps: z.string().regex(/^[1-9][0-9]*(-[1-9][0-9]*)?$/, 'Format „8“ oder „8-12“').nullable(),
    target_seconds: intIn(1, MAX_INT).nullable(),
    default_weight_kg: z.number().positive().max(1000).nullable(),
    cue: text,
    video_query: text,
    phase: z.enum(V2_PHASES),
    zones: zonesSchema,
    equipment: z.enum(EQUIPMENT_KEYS),
    unilateral: z.boolean(),
    band_assisted: z.boolean(),
    rest_seconds: intIn(0, 600),
    load_unit: z.enum(LOAD_UNITS).nullable(),
    rule: z.enum(V2_RULES),
    alternative: idSchema.nullable(),
    interval: idSchema.nullable(),
  })
  .strict();

const daySchema = z
  .object({
    key: idSchema,
    name: text,
    focus: z.string().max(LIMITS.text),
    weekday: z.enum(WEEKDAY_KEYS).nullable(),
    minutes: z.tuple([intIn(1, 360), intIn(1, 360)]),
    exercises: z.array(exerciseV2Schema).min(1).max(LIMITS.exercisesPerDay),
  })
  .strict();

const blockSchema = z
  .object({
    first: intIn(1, MAX_INT),
    last: intIn(1, MAX_INT),
    rir: z.tuple([intIn(0, 5), intIn(0, 5)]),
    set_cap: intIn(1, 20).nullable(),
    review: z.boolean(),
  })
  .strict();

const stageSchema = z
  .object({
    through_week: intIn(1, MAX_INT),
    rounds: intIn(1, MAX_INT),
    work_seconds: intIn(1, MAX_INT),
    recovery_seconds: intIn(0, MAX_INT),
    max_work_seconds: intIn(1, MAX_INT),
    goal_meters: intIn(1, MAX_INT).nullable(),
  })
  .strict();

const timedTargetSchema = z
  .object({
    max_seconds: intIn(1, MAX_INT),
    weight_kg: z.number().positive().max(1000).nullable(),
  })
  .strict();

const keyedRecord = (valueSchema, max) =>
  z
    .record(idSchema, valueSchema)
    .refine((obj) => Object.keys(obj).length <= max, { message: `höchstens ${max} Einträge` });

const baseV2Schema = z
  .object({
    schema_version: z.literal(2),
    name: text,
    music_url: z
      .string()
      .max(2000)
      .url()
      .regex(/^https?:\/\//, 'muss mit http(s):// beginnen')
      .nullable(),
    start_date: z.string().refine(isRealDate, 'kein gültiges Kalenderdatum (JJJJ-MM-TT)'),
    timezone: z.literal(V2_TIMEZONE),
    weeks: intIn(1, 52),
    days: z.array(daySchema).min(1).max(LIMITS.days),
    short_day: daySchema,
    alternatives: z.array(exerciseV2Schema).max(LIMITS.alternatives),
    blocks: z.array(blockSchema).min(1).max(LIMITS.blocks),
    intervals: keyedRecord(z.array(stageSchema).min(1).max(LIMITS.stages), LIMITS.intervals),
    timed_targets: keyedRecord(timedTargetSchema, LIMITS.timedTargets),
    checkpoints: z
      .array(intIn(1, MAX_INT))
      .max(LIMITS.checkpoints)
      .refine((list) => new Set(list).size === list.length, 'Checkpoints doppelt'),
    dumbbells_kg: z
      .array(z.number().positive().max(1000))
      .min(1)
      .max(LIMITS.dumbbells)
      .refine((list) => new Set(list).size === list.length, 'Gewichte doppelt'),
  })
  .strict();

/** Alle Übungen eines v2-Plans: Tage, Kurzprogramm und Alternativen — mit Pfad. */
export function planV2ExerciseEntries(plan) {
  const entries = [];
  (plan.days ?? []).forEach((day, d) =>
    (day.exercises ?? []).forEach((exercise, e) => entries.push({ exercise, path: ['days', d, 'exercises', e] }))
  );
  (plan.short_day?.exercises ?? []).forEach((exercise, e) =>
    entries.push({ exercise, path: ['short_day', 'exercises', e] })
  );
  (plan.alternatives ?? []).forEach((exercise, e) => entries.push({ exercise, path: ['alternatives', e] }));
  return entries;
}

// Fachliche Regeln (check.py). Jede Verletzung mit Feldpfad und deutscher Meldung.
function semanticIssues(p) {
  const issues = [];
  const add = (path, message) => issues.push({ code: 'custom', path, message });

  const dayEntries = [
    ...p.days.map((day, i) => ({ day, path: ['days', i] })),
    { day: p.short_day, path: ['short_day'] },
  ];
  const entries = planV2ExerciseEntries(p);

  // IDs und Keys global eindeutig (Tage, Kurzprogramm, Übungen, Alternativen).
  const seen = new Map();
  for (const { day, path } of dayEntries) {
    if (seen.has(day.key)) add([...path, 'key'], `Schlüssel „${day.key}“ ist doppelt vergeben`);
    seen.set(day.key, path);
  }
  for (const { exercise, path } of entries) {
    if (seen.has(exercise.id)) add([...path, 'id'], `ID „${exercise.id}“ ist doppelt vergeben`);
    seen.set(exercise.id, path);
  }

  // Wochentage: jeder Tag genau einer, keiner doppelt; Kurzprogramm ohne.
  const weekdays = new Set();
  p.days.forEach((day, i) => {
    if (day.weekday == null) add(['days', i, 'weekday'], 'Wochentag fehlt');
    else if (weekdays.has(day.weekday)) add(['days', i, 'weekday'], `Wochentag „${day.weekday}“ ist doppelt`);
    weekdays.add(day.weekday);
  });
  if (p.short_day.weekday !== null) add(['short_day', 'weekday'], 'Kurzprogramm hat keinen eigenen Wochentag (null)');

  const [y, m, d] = p.start_date.split('-').map(Number);
  if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 1) add(['start_date'], 'Start muss ein Montag sein');

  p.dumbbells_kg.forEach((kg, i) => {
    if (i > 0 && kg <= p.dumbbells_kg[i - 1]) add(['dumbbells_kg', i], 'Gewichte aufsteigend sortieren');
  });

  for (const { day, path } of dayEntries) {
    const cooldown = day.exercises.filter((e) => e.phase === 'cooldown');
    if (cooldown.length > 4) add([...path, 'exercises'], 'höchstens 4 Cooldown-Übungen pro Tag');
    day.exercises.forEach((e, i) => {
      if (e.phase === 'cooldown' && e.sets !== 1) add([...path, 'exercises', i, 'sets'], 'Cooldown-Übungen haben genau 1 Satz');
    });
    if (day.minutes[0] > day.minutes[1]) add([...path, 'minutes'], 'Minuten: von ≤ bis');
  }

  // Blöcke lückenlos ab Woche 1 bis zur letzten Woche, nicht überlappend.
  let last = 0;
  p.blocks.forEach((b, i) => {
    if (b.first !== last + 1) add(['blocks', i, 'first'], `Block muss in Woche ${last + 1} beginnen`);
    if (b.last < b.first) add(['blocks', i, 'last'], 'Blockende vor Blockbeginn');
    if (b.rir[0] > b.rir[1]) add(['blocks', i, 'rir'], 'RIR: von ≤ bis');
    last = b.last;
  });
  if (last !== p.weeks) add(['blocks'], `Blöcke müssen genau bis Woche ${p.weeks} reichen`);
  p.checkpoints.forEach((c, i) => {
    if (c > p.weeks) add(['checkpoints', i], `Checkpoint nach Woche ${p.weeks} liegt außerhalb des Plans`);
  });

  for (const [key, stages] of Object.entries(p.intervals)) {
    let through = 0;
    stages.forEach((s, i) => {
      if (s.through_week <= through) add(['intervals', key, i, 'through_week'], 'Stufen müssen aufsteigend enden');
      if (s.work_seconds > s.max_work_seconds) add(['intervals', key, i, 'work_seconds'], 'Arbeitszeit über max_work_seconds');
      through = s.through_week;
    });
    if (through !== p.weeks) add(['intervals', key], `Stufen müssen bis Woche ${p.weeks} reichen`);
  }

  const alternativeIds = new Set(p.alternatives.map((e) => e.id));
  const allIds = new Set(entries.map((e) => e.exercise.id));
  for (const key of Object.keys(p.timed_targets)) {
    if (!allIds.has(key)) add(['timed_targets', key], `Zeitvorgabe für unbekannte Übung „${key}“`);
  }

  for (const { exercise: e, path } of entries) {
    const at = (field) => [...path, field];
    if (e.alternative != null) {
      if (!alternativeIds.has(e.alternative)) add(at('alternative'), `Alternative „${e.alternative}“ existiert nicht`);
      else if (alternativeIds.has(e.id)) add(at('alternative'), 'Alternativen dürfen keine eigene Alternative haben');
    }
    const primary = new Set(e.zones.primary);
    if (e.zones.secondary.some((z2) => primary.has(z2))) add(at('zones'), 'Zone ist primär und sekundär zugleich');
    if (e.zones.primary.length !== primary.size || new Set(e.zones.secondary).size !== e.zones.secondary.length) {
      add(at('zones'), 'Zone doppelt');
    }
    if (e.target_reps) {
      const [lo, hi = lo] = e.target_reps.split('-').map(Number);
      if (lo > hi) add(at('target_reps'), 'Wiederholungen: von ≤ bis');
    }

    // Typ-Kombinationen (JSON-Schema allOf).
    if (e.type === 'wt' || e.type === 'bw') {
      if (e.target_reps == null) add(at('target_reps'), 'Wiederholungen fehlen');
      if (e.target_seconds != null) add(at('target_seconds'), 'Dauer nur bei Zeit/Cardio');
      if (e.type === 'wt' && e.default_weight_kg == null) add(at('default_weight_kg'), 'Startgewicht fehlt');
      if (e.type === 'bw' && e.default_weight_kg != null) add(at('default_weight_kg'), 'Körpergewicht-Übung ohne Startgewicht');
    } else {
      if (e.target_reps != null) add(at('target_reps'), 'Wiederholungen nur bei wt/bw');
      if (e.target_seconds == null) add(at('target_seconds'), 'Dauer fehlt');
      if (e.default_weight_kg != null) add(at('default_weight_kg'), 'Startgewicht nur bei wt (Last steht in timed_targets)');
    }

    if ((e.interval != null) !== (e.rule === 'interval')) add(at('interval'), 'Intervall-Referenz genau bei Regel „interval“');
    if (!RULE_TYPES[e.rule].includes(e.type)) add(at('rule'), `Regel „${e.rule}“ passt nicht zu Typ „${e.type}“`);
    if ((e.type === 'wt' || e.rule === 'carry') !== (e.load_unit != null)) {
      add(at('load_unit'), 'Lasteinheit genau bei wt und carry');
    }
    if (e.equipment === 'kurzhantel' && e.type === 'wt' && !p.dumbbells_kg.includes(e.default_weight_kg)) {
      add(at('default_weight_kg'), 'Gewicht ist nicht in dumbbells_kg');
    }
    if (e.rule === 'interval' && e.interval != null) {
      const stages = p.intervals[e.interval];
      if (!stages) add(at('interval'), `Intervall „${e.interval}“ existiert nicht`);
      else {
        const s = stages[0];
        const expected = s.rounds * (s.work_seconds + s.recovery_seconds);
        if (e.target_seconds !== expected) add(at('target_seconds'), `Startwert muss ${expected} s sein (Runden × Arbeit+Erholung)`);
      }
    }
    const timed = p.timed_targets[e.id];
    if ((e.rule === 'carry' || e.rule === 'hold') && !timed) add(at('rule'), 'Zeitvorgabe in timed_targets fehlt');
    if (timed) {
      if (!['time', 'cardio'].includes(e.type) || timed.max_seconds < (e.target_seconds ?? 0)) {
        add(['timed_targets', e.id, 'max_seconds'], 'Maximaldauer muss ≥ Startdauer sein (nur Zeit/Cardio)');
      }
      if (e.rule === 'carry' ? !p.dumbbells_kg.includes(timed.weight_kg) : timed.weight_kg !== null) {
        add(['timed_targets', e.id, 'weight_kg'], e.rule === 'carry' ? 'Tragegewicht muss in dumbbells_kg stehen' : 'Gewicht nur beim Tragen');
      }
    }
  }
  return issues;
}

export const planV2Schema = baseV2Schema.superRefine((plan, ctx) => {
  for (const issue of semanticIssues(plan)) ctx.addIssue(issue);
});

// --- Deutsche Meldungen für Struktur-Fehler --------------------------------

function structuralMessage(issue) {
  switch (issue.code) {
    case 'unrecognized_keys':
      return `Unbekanntes Feld: ${issue.keys.join(', ')}`;
    case 'invalid_type':
      return issue.received === 'undefined' ? 'Pflichtfeld fehlt' : `falscher Typ (erwartet ${issue.expected})`;
    case 'invalid_literal':
      return `muss ${JSON.stringify(issue.expected)} sein`;
    case 'invalid_enum_value':
      return `ungültiger Wert, erlaubt: ${issue.options.join(', ')}`;
    case 'too_small':
      return issue.type === 'array' ? `mindestens ${issue.minimum} Einträge` : `zu klein (min. ${issue.minimum})`;
    case 'too_big':
      return issue.type === 'array' ? `höchstens ${issue.maximum} Einträge` : `zu groß (max. ${issue.maximum})`;
    case 'invalid_string':
      return issue.validation === 'url' ? 'keine gültige URL' : issue.message;
    default:
      return issue.message;
  }
}

/** Zod-Issue → { path, message (deutsch), code }. */
export function germanIssue(issue) {
  const message = issue.code === 'custom' ? issue.message : structuralMessage(issue);
  return { code: issue.code, path: issue.path, message };
}

/**
 * Plan prüfen, nach numerischer schema_version verzweigt. v1 läuft über das
 * bisherige Schema (unverändert), v2 strikt. Unbekannte Versionen werden
 * abgelehnt; v2-Felder in einem v1-Plan ebenfalls (kein stilles Downgrade).
 * `v1Schema` wird hineingereicht, um einen Import-Zyklus zu vermeiden.
 */
export function parseVersionedPlan(input, v1Schema) {
  const fail = (issues) => ({ success: false, issues: issues.map(germanIssue) });
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return fail([{ code: 'custom', path: [], message: 'Plan muss ein JSON-Objekt sein' }]);
  }
  const version = input.schema_version;
  if (version === 1) {
    const v2Keys = ACCEPTED_TOP_LEVEL_V2_ONLY.filter((key) => key in input);
    if (v2Keys.length) {
      return fail([{ code: 'custom', path: ['schema_version'], message: `v2-Felder (${v2Keys.join(', ')}) brauchen schema_version 2` }]);
    }
    const result = v1Schema.safeParse(input);
    return result.success ? { success: true, data: result.data, version: 1 } : fail(result.error.issues);
  }
  if (version === 2) {
    const result = planV2Schema.safeParse(input);
    return result.success ? { success: true, data: result.data, version: 2 } : fail(result.error.issues);
  }
  return fail([{ code: 'custom', path: ['schema_version'], message: 'Nicht unterstützte schema_version (erlaubt: 1 oder 2)' }]);
}

/** Pfad als 'days.0.exercises.1.id' — für Meldungen. */
export function issuePath(issue) {
  return (issue.path ?? []).join('.');
}
