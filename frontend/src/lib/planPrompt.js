import { EQUIPMENT_LABELS, MUSCLE_ZONES } from 'shared/muscles';
import {
  exerciseV2Schema,
  ID_PATTERN,
  LIMITS,
  LOAD_UNITS,
  planV2Schema,
  RIR_RULES,
  RULE_TYPES,
  V2_MODES,
  V2_PHASES,
  V2_RULES,
  V2_TIMEZONE,
  V2_TYPES,
  WEEKDAY_KEYS,
} from 'shared/planV2';

const EXAMPLE = {
  schema_version: 1,
  name: 'Oberkörper / Unterkörper',
  music_url: null,
  days: [
    {
      key: 'oberkoerper_a',
      name: 'Oberkörper A',
      focus: 'Drücken im Fokus',
      weekday: 'mon',
      exercises: [
        {
          id: 'bankdruecken-langhantel',
          name: 'Bankdrücken (Langhantel)',
          muscle: 'Brust · Trizeps',
          type: 'wt',
          sets: 4,
          target_reps: '6-10',
          target_seconds: null,
          default_weight_kg: 40,
          cue: 'Schulterblätter zusammen, Stange zur unteren Brust.',
          video_query: 'Bankdrücken Langhantel Technik',
          phase: 'main',
          zones: { primary: ['brust'], secondary: ['trizeps', 'schultern'] },
          equipment: 'langhantel',
        },
        {
          id: 'plank',
          name: 'Plank',
          muscle: 'Rumpf',
          type: 'time',
          sets: 3,
          target_reps: null,
          target_seconds: 45,
          default_weight_kg: null,
          cue: 'Körper eine Linie, Po anspannen.',
          video_query: 'Plank richtige Ausführung',
          phase: 'main',
          zones: { primary: ['core'], secondary: ['schultern', 'gesaess'] },
          equipment: 'koerpergewicht',
        },
        {
          id: 'brustdehnung-tuerrahmen',
          name: 'Brustdehnung am Türrahmen',
          muscle: 'Brust · Schulter',
          type: 'time',
          sets: 1,
          target_reps: null,
          target_seconds: 40,
          default_weight_kg: null,
          cue: 'Unterarm am Rahmen, Oberkörper langsam wegdrehen.',
          video_query: 'Brustdehnung Türrahmen',
          phase: 'cooldown',
          zones: { primary: ['brust'], secondary: ['schultern'] },
          equipment: 'koerpergewicht',
        },
      ],
    },
  ],
};

function contextLines({ daysPerWeek, equipment, goal, notes }) {
  const lines = [];
  if (daysPerWeek) lines.push(`- Trainingstage pro Woche: ${daysPerWeek}`);
  const available = [...(equipment ?? [])].map((key) => EQUIPMENT_LABELS[key] ?? key);
  if (available.length) lines.push(`- Verfügbare Ausrüstung: ${available.join(', ')}`);
  if (goal?.trim()) lines.push(`- Ziel: ${goal.trim()}`);
  if (notes?.trim()) lines.push(`- Weitere Hinweise: ${notes.trim()}`);
  return lines.length ? lines.join('\n') : '- (keine Angaben — triff sinnvolle Annahmen und nenne sie kurz vor dem JSON)';
}

/**
 * Prompt, den der Nutzer in einen beliebigen KI-Assistenten einfügt. Ergebnis ist
 * JSON, das der Import in dieser App unverändert annimmt.
 */
export function buildPlanPrompt(input = {}) {
  return `Du erstellst einen Trainingsplan als JSON für eine Fitness-App. Halte dich exakt an das Schema — die App validiert streng und lehnt jede Abweichung ab.

## Kontext
${contextLines(input)}

## Regeln
1. Antworte mit GENAU EINEM JSON-Objekt in einem \`\`\`json-Codeblock. Kein Text davor oder danach.
2. \`schema_version\` ist immer die Zahl 1.
3. Jede \`id\` (Übung) und jeder \`key\` (Tag) ist im GESAMTEN Plan einmalig. Kleinbuchstaben, Bindestriche, keine Umlaute (ä→ae, ö→oe, ü→ue, ß→ss).
4. Jeder Tag braucht mindestens eine Übung. Der Plan braucht mindestens einen Tag.
5. Alle Felder jeder Übung müssen gesetzt sein — unbenutzte Zahlenfelder auf \`null\`, nicht weglassen.
6. Deutsche Bezeichnungen und Cues. Der Cue ist ein kurzer Ausführungshinweis (max. 1-2 Sätze).

## Feldreferenz
- \`name\` (Plan): frei wählbar, nicht leer.
- \`music_url\`: \`null\` oder eine vollständige URL zu einer Playlist.
- Tag: \`key\` (einmalig, technisch), \`name\` (Anzeigename), \`focus\` (kurzer Fokus-Text, darf "" sein), \`weekday\`: \`null\` oder einer von \`mon\`,\`tue\`,\`wed\`,\`thu\`,\`fri\`,\`sat\`,\`sun\`. Entweder ALLE Tage bekommen einen Wochentag oder keiner.
- \`type\`: \`wt\` (mit Gewicht), \`bw\` (Körpergewicht), \`time\` (Halten/Zeit), \`cardio\`.
- \`sets\`: ganze Zahl 1-20.
- \`target_reps\`: String wie \`"8-12"\` bei \`wt\`/\`bw\`, sonst \`null\`.
- \`target_seconds\`: ganze Zahl in SEKUNDEN bei \`time\`/\`cardio\` (25 Minuten = 1500), sonst \`null\`.
- \`default_weight_kg\`: Zahl > 0 nur bei \`type: "wt"\`, sonst \`null\`.
- \`video_query\`: Suchbegriff für eine Technik-Demo auf YouTube.
- \`phase\`: \`main\` für das Training, \`cooldown\` für Dehnübungen am Ende (zählen nicht in Volumen, Rekorde und Progression). Höchstens 4 Cooldown-Übungen pro Tag, jeweils \`sets: 1\`.
- \`zones\`: Muskelgruppen für die 3D-Anzeige. \`primary\` = direkt belastet, \`secondary\` = mitarbeitend. Erlaubte Werte (nur diese, exakt so geschrieben):
  ${MUSCLE_ZONES.join(', ')}
  Bevorzuge die Teilzonen (z. B. \`brust_oben\`, \`schultern_seite\`, \`ruecken_lat\`, \`core_seitlich\`, \`gesaess_seite\`, \`waden_soleus\`); die Sammel-Keys \`brust\`, \`schultern\`, \`core\`, \`ruecken\`, \`gesaess\`, \`waden\` nur, wenn die Übung den ganzen Muskel gleichmäßig trifft.
- \`equipment\`: genau einer von: ${Object.keys(EQUIPMENT_LABELS).join(', ')}.

## Beispiel (gültiges Minimalformat)
\`\`\`json
${JSON.stringify(EXAMPLE, null, 2)}
\`\`\`

Erstelle jetzt den Plan.`;
}

// --- v2 ----------------------------------------------------------------------
// Feldlisten kommen aus dem zentralen Zod-Schema, damit Prompt und Validierung
// nicht auseinanderlaufen. ZodEffects (refine) einmal auspacken.
const unwrap = (schema) => (schema?._def?.schema ? unwrap(schema._def.schema) : schema);
const keysOf = (schema) => Object.keys(unwrap(schema).shape);
const planShape = unwrap(planV2Schema).shape;

export const V2_FIELDS = {
  plan: keysOf(planV2Schema),
  day: keysOf(planShape.days.element),
  exercise: keysOf(exerciseV2Schema),
  block: keysOf(planShape.blocks.element),
  stage: keysOf(unwrap(planShape.intervals).valueSchema.element),
  timedTarget: keysOf(unwrap(planShape.timed_targets).valueSchema),
};

const code = (list) => list.map((v) => `\`${v}\``).join(', ');

const v2Exercise = (overrides) => ({
  id: '',
  name: '',
  muscle: '',
  type: 'bw',
  sets: 3,
  target_reps: null,
  target_seconds: null,
  default_weight_kg: null,
  cue: '',
  video_query: '',
  phase: 'main',
  zones: { primary: [], secondary: [] },
  equipment: 'koerpergewicht',
  unilateral: false,
  band_assisted: false,
  rest_seconds: 90,
  load_unit: null,
  rule: 'fixed',
  alternative: null,
  interval: null,
  ...overrides,
});

// Kleines, gültiges Beispiel (Test prüft es gegen parsePlan). Bewusst ohne
// persönliche Angaben.
export const EXAMPLE_V2 = {
  schema_version: 2,
  name: 'Beispiel – Kraft & Laufen',
  music_url: null,
  start_date: '2027-01-04',
  timezone: V2_TIMEZONE,
  weeks: 4,
  days: [
    {
      key: 'ganzkoerper',
      name: 'Ganzkörper',
      focus: 'Kraft',
      weekday: 'mon',
      minutes: [45, 55],
      exercises: [
        v2Exercise({
          id: 'rudern-kh',
          name: 'Einarmiges Rudern',
          muscle: 'Rücken · Bizeps',
          type: 'wt',
          target_reps: '8-12',
          default_weight_kg: 10,
          cue: 'Rücken gerade, Ellbogen zur Hüfte ziehen.',
          video_query: 'Einarmiges Kurzhantel Rudern Technik',
          zones: { primary: ['ruecken_lat'], secondary: ['bizeps'] },
          equipment: 'kurzhantel',
          unilateral: true,
          load_unit: 'per_hand',
          rule: 'double',
        }),
        v2Exercise({
          id: 'liegestuetz',
          name: 'Liegestütze',
          muscle: 'Brust · Trizeps',
          target_reps: '6-12',
          cue: 'Körper bleibt eine Linie.',
          video_query: 'Liegestütze richtige Ausführung',
          zones: { primary: ['brust'], secondary: ['trizeps'] },
          rule: 'reps',
          alternative: 'knie-liegestuetz',
        }),
      ],
    },
    {
      key: 'laufen',
      name: 'Intervalllauf',
      focus: 'Ausdauer',
      weekday: 'wed',
      minutes: [30, 40],
      exercises: [
        v2Exercise({
          id: 'lauf-intervalle',
          name: 'Laufen und Gehen im Wechsel',
          muscle: 'Quads · Waden',
          type: 'cardio',
          sets: 1,
          target_seconds: 1080,
          cue: 'Locker laufen, zügig gehen.',
          video_query: 'Laufband Intervalle Anfänger',
          zones: { primary: ['quads'], secondary: ['waden'] },
          equipment: 'cardio',
          rest_seconds: 0,
          rule: 'interval',
          interval: 'lauf',
        }),
      ],
    },
  ],
  short_day: {
    key: 'kurz',
    name: 'Kurzprogramm',
    focus: 'Wenn wenig Zeit ist',
    weekday: null,
    minutes: [15, 20],
    exercises: [
      v2Exercise({
        id: 'unterarmstuetz',
        name: 'Unterarmstütz',
        muscle: 'Rumpf',
        type: 'time',
        target_seconds: 30,
        cue: 'Po anspannen, nicht durchhängen.',
        video_query: 'Unterarmstütz Plank Technik',
        zones: { primary: ['core'], secondary: ['schultern'] },
        rest_seconds: 60,
        rule: 'hold',
      }),
    ],
  },
  alternatives: [
    v2Exercise({
      id: 'knie-liegestuetz',
      name: 'Liegestütze auf den Knien',
      muscle: 'Brust · Trizeps',
      target_reps: '8-15',
      cue: 'Hüfte gestreckt, Brust zum Boden.',
      video_query: 'Knie Liegestütze Technik',
      zones: { primary: ['brust'], secondary: ['trizeps'] },
      rule: 'reps',
    }),
  ],
  blocks: [
    { first: 1, last: 2, rir: [3, 4], set_cap: 2, review: false },
    { first: 3, last: 4, rir: [2, 3], set_cap: null, review: true },
  ],
  intervals: {
    lauf: [
      { through_week: 2, rounds: 3, work_seconds: 240, recovery_seconds: 120, max_work_seconds: 300, goal_meters: null },
      { through_week: 4, rounds: 3, work_seconds: 360, recovery_seconds: 90, max_work_seconds: 420, goal_meters: null },
    ],
  },
  timed_targets: { unterarmstuetz: { max_seconds: 60, weight_kg: null } },
  checkpoints: [4],
  dumbbells_kg: [5, 10, 15],
};

const ruleTypeLines = () =>
  V2_RULES.map((rule) => `  - \`${rule}\` → type ${code(RULE_TYPES[rule])}`).join('\n');

/**
 * v2-Prompt („Zeitplan“-Format): Startdatum, Wochenblöcke, Kurzprogramm,
 * Alternativen, Intervalle. Alle Listen und Grenzen aus shared/planV2.
 */
export function buildPlanPromptV2(input = {}) {
  return `Du erstellst einen Trainingsplan als JSON (Schema-Version 2) für eine Fitness-App. Die App validiert STRIKT: unbekannte Felder, fehlende Felder oder falsche Typen lehnen den ganzen Plan ab.

## Kontext
${contextLines(input)}

## Regeln
1. Antworte mit GENAU EINEM JSON-Objekt in einem \`\`\`json-Codeblock. Kein Text davor oder danach.
2. \`schema_version\` ist die Zahl 2. Jedes Objekt enthält GENAU die unten genannten Felder — keins weglassen, keins erfinden. Unbenutzte Werte auf \`null\`.
3. Alle \`id\`s und \`key\`s (Tage, Kurzprogramm, Übungen, Alternativen) sind im GESAMTEN Plan einmalig und passen auf ${ID_PATTERN} (nur a–z und einzelne Bindestriche, keine Ziffern, keine Umlaute).
4. \`start_date\` ist ein reines Datum \`JJJJ-MM-TT\`, ein Montag in der Zukunft. \`timezone\` ist immer \`"${V2_TIMEZONE}"\`. \`weeks\`: 1–52.
5. Jeder Tag in \`days\` hat einen eigenen \`weekday\` (${code(WEEKDAY_KEYS)}), keiner doppelt, höchstens ${LIMITS.days} Tage. \`short_day\` ist das Kurzprogramm für Tage mit wenig Zeit: \`weekday: null\`, es ersetzt einen Termin und ist kein zusätzlicher Tag.
6. \`blocks\` decken die Wochen lückenlos ab: der erste beginnt bei Woche 1, jeder nächste direkt nach dem vorigen, der letzte endet bei \`weeks\`.
7. Jedes Intervall in \`intervals\` ist eine Liste von Stufen mit aufsteigendem \`through_week\`; die letzte Stufe endet bei \`weeks\`. \`work_seconds\` ≤ \`max_work_seconds\`.
8. Referenzen müssen existieren: \`alternative\` zeigt auf eine \`id\` in \`alternatives\` (Alternativen selbst haben \`alternative: null\`), \`interval\` auf einen Schlüssel in \`intervals\`, jeder Schlüssel in \`timed_targets\` auf eine Übungs-\`id\`.
9. Deutsche Bezeichnungen und Cues. Der Cue ist ein kurzer Ausführungshinweis (max. 1–2 Sätze), nie leer.
10. Keine persönlichen Gesundheitsdaten in den Plan schreiben.

## Felder
- Plan: ${code(V2_FIELDS.plan)}
- Tag (\`days[]\` und \`short_day\`): ${code(V2_FIELDS.day)}. \`minutes\`: \`[von, bis]\` geschätzte Dauer, von ≤ bis.
- Übung (in Tagen und \`alternatives\`): ${code(V2_FIELDS.exercise)}
- Block: ${code(V2_FIELDS.block)}. \`rir\`: \`[von, bis]\` je 0–5; \`set_cap\`: maximale Satzzahl für Hauptübungen oder \`null\`; \`review\`: Woche zur Überprüfung.
- Intervall-Stufe: ${code(V2_FIELDS.stage)}. \`goal_meters\`: Zahl oder \`null\`.
- Zeitvorgabe (\`timed_targets[id]\`): ${code(V2_FIELDS.timedTarget)}
- \`checkpoints\`: Wochennummern (≤ \`weeks\`) für Zwischenbilanzen. \`dumbbells_kg\`: verfügbare Hantelgewichte, aufsteigend, ohne Doppelte.

## Werte
- \`type\`: ${code(V2_TYPES)}. \`wt\`/\`bw\` brauchen \`target_reps\` (z. B. \`"8-12"\`) und \`target_seconds: null\`; \`time\`/\`cardio\` brauchen \`target_seconds\` (ganze SEKUNDEN) und \`target_reps: null\`.
- \`default_weight_kg\`: Zahl nur bei \`wt\` (bei \`kurzhantel\` ein Wert aus \`dumbbells_kg\`), sonst \`null\`.
- \`phase\`: ${code(V2_PHASES)}. Höchstens 4 \`cooldown\`-Übungen pro Tag, jeweils \`sets: 1\`.
- \`rule\` (Progressionsregel) und erlaubter \`type\`:
${ruleTypeLines()}
  RIR-Ziele gelten für ${code(RIR_RULES)}. \`hold\` und \`carry\` brauchen einen Eintrag in \`timed_targets\` (\`max_seconds\` ≥ \`target_seconds\`; \`weight_kg\` nur bei \`carry\`, aus \`dumbbells_kg\`, sonst \`null\`).
- \`interval\`: genau bei \`rule: "interval"\` gesetzt. \`target_seconds\` = Runden × (Arbeit + Erholung) der ersten Stufe.
- \`load_unit\`: ${code(LOAD_UNITS)} genau bei \`type: "wt"\` oder \`rule: "carry"\`, sonst \`null\`.
- \`rest_seconds\`: Pause nach dem Satz, 0–600.
- \`unilateral\`: Satz je Seite. \`band_assisted\`: Band als Hilfe.
- \`zones\`: \`primary\` (mind. 1) und \`secondary\`, keine Zone doppelt. Erlaubt: ${MUSCLE_ZONES.join(', ')}
- \`equipment\`: genau einer von ${Object.keys(EQUIPMENT_LABELS).join(', ')}.
- Die App bietet pro Termin die Modi ${code(V2_MODES)}; \`light\` und \`short\` leitet sie selbst ab, dafür keine eigenen Tage anlegen.

## Grenzen
Höchstens ${LIMITS.exercisesPerDay} Übungen pro Tag, ${LIMITS.alternatives} Alternativen, ${LIMITS.blocks} Blöcke, ${LIMITS.intervals} Intervalle, ${LIMITS.timedTargets} Zeitvorgaben, ${LIMITS.dumbbells} Hantelgewichte, Texte bis ${LIMITS.text} Zeichen.

## Beispiel (gültig, verkürzt)
\`\`\`json
${JSON.stringify(EXAMPLE_V2, null, 2)}
\`\`\`

Erstelle jetzt den Plan.`;
}
