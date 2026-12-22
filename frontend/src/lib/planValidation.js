import { parsePlan, planSchema } from 'shared';
import { EXERCISE_TYPE_LABELS } from './planDefaults.js';

const FIELD_LABELS = {
  name: 'Name',
  focus: 'Fokus',
  muscle: 'Muskelgruppe',
  type: 'Typ',
  sets: 'Sätze',
  target_reps: 'Wiederholungen',
  target_seconds: 'Dauer',
  default_weight_kg: 'Startgewicht',
  cue: 'Technik-Hinweis',
  video_query: 'Video-Suche',
  weekday: 'Wochentag',
  exercises: 'Übungen',
  days: 'Trainingstage',
  schema_version: 'Schema-Version',
  key: 'Tag-Schlüssel',
  id: 'Übungs-ID',
  phase: 'Phase',
  music_url: 'Musik-Playlist',
  start_date: 'Startdatum',
  timezone: 'Zeitzone',
  weeks: 'Wochen',
  minutes: 'Minuten',
  rest_seconds: 'Pause',
  rule: 'Regel',
  load_unit: 'Lasteinheit',
  alternative: 'Alternative',
  interval: 'Intervall',
  zones: 'Muskelzonen',
  equipment: 'Ausrüstung',
  dumbbells_kg: 'Hanteln',
  checkpoints: 'Checkpoints',
  max_seconds: 'Maximaldauer',
  weight_kg: 'Gewicht',
  rir: 'RIR',
};

// v2-Sammlungen: Segment + Index → „Block 2“, Segment allein → Label.
const INDEXED_LABELS = { blocks: 'Block', alternatives: 'Alternative' };
const GROUP_LABELS = { short_day: 'Kurzprogramm', intervals: 'Intervalle', timed_targets: 'Zeitvorgaben', blocks: 'Blöcke' };

function pathToGerman(path) {
  if (!path?.length) return 'Plan';
  const parts = [];
  for (let i = 0; i < path.length; i += 1) {
    const segment = path[i];
    if (segment === 'days' && typeof path[i + 1] === 'number') {
      parts.push(`Tag ${path[i + 1] + 1}`);
      i += 1;
      continue;
    }
    if (segment === 'exercises' && typeof path[i + 1] === 'number') {
      parts.push(`Übung ${path[i + 1] + 1}`);
      i += 1;
      continue;
    }
    if (INDEXED_LABELS[segment] && typeof path[i + 1] === 'number') {
      parts.push(`${INDEXED_LABELS[segment]} ${path[i + 1] + 1}`);
      i += 1;
      continue;
    }
    if (GROUP_LABELS[segment]) {
      parts.push(GROUP_LABELS[segment]);
    } else if (FIELD_LABELS[segment]) {
      parts.push(FIELD_LABELS[segment]);
    } else if (typeof segment === 'string' && /^[a-z-]+$/.test(segment)) {
      // v2-Schlüssel (Intervall-ID, Übungs-ID in timed_targets) — roh zeigen.
      parts.push(`„${segment}“`);
    }
  }
  return parts.join(', ') || 'Plan';
}

function messageToGerman(issue) {
  const { code, message, path } = issue;
  const location = pathToGerman(path);
  const field = path?.[path.length - 1];

  if (message === 'exercise ids must be unique within the plan') {
    return 'Übungs-IDs müssen im gesamten Plan eindeutig sein.';
  }
  if (message === 'day keys must be unique within the plan') {
    return 'Tag-Schlüssel müssen im gesamten Plan eindeutig sein.';
  }

  if (field === 'type' && code === 'invalid_enum_value') {
    const allowed = Object.values(EXERCISE_TYPE_LABELS).join(', ');
    return `${location}: Typ muss einer von ${allowed} sein.`;
  }

  if (field === 'weekday' && code === 'invalid_enum_value') {
    return `${location}: Ungültiger Wochentag.`;
  }

  if (code === 'too_small' && issue.type === 'string') {
    return `${location}: Pflichtfeld — bitte ausfüllen.`;
  }
  if (code === 'too_small' && issue.type === 'array') {
    return `${location}: Mindestens ein Eintrag erforderlich.`;
  }
  if (code === 'invalid_string' && issue.validation === 'url') {
    return `${location}: Bitte eine vollständige URL angeben (mit https://).`;
  }
  if (code === 'invalid_type') {
    return `${location}: Ungültiger Wert.`;
  }
  if (code === 'invalid_literal') {
    return `${location}: Ungültige Schema-Version.`;
  }

  return `${location}: ${message}`;
}

export function validatePlan(plan) {
  if (plan?.schema_version === 2) {
    const parsed = parsePlan(plan);
    if (parsed.success) return { ok: true, data: parsed.data, errors: [] };
    return { ok: false, data: null, errors: parsed.issues.map((issue) => ({ path: issue.path, message: locatedMessage(issue) })) };
  }
  const result = planSchema.safeParse(plan);
  if (result.success) {
    return { ok: true, data: result.data, errors: [] };
  }
  const errors = result.error.issues.map((issue) => ({
    path: issue.path,
    message: messageToGerman(issue),
  }));
  return { ok: false, data: null, errors };
}

// Issues aus parsePlan bzw. 422-Antworten tragen schon eine deutsche Meldung
// (shared germanIssue) — hier nur noch den Ort voranstellen.
const locatedMessage = (issue) => messageToGerman({ ...issue, code: 'custom' });

export function formatZodDetails(details) {
  if (!details?.length) return [];
  return details.map((issue) => locatedMessage(issue));
}
