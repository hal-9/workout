import { z } from 'zod';
import { addDays, mondayOf, parsePlan, WEEKDAY_KEYS } from 'shared';
import { allPlanExercises } from 'shared/exerciseProgress';
import { applyV2Proposals } from 'shared/progressionV2';
import { EQUIPMENT_KEYS } from 'shared/muscles';
import { prioritiesFor } from 'shared/sessionFit';
import { checkpointView } from './checkpoints.js';
import { listGoals } from './goals.js';
import { todayLocal } from './planSchedule.js';
import { userState } from './planV2Sessions.js';
import { v2Proposals } from './progression.js';
import { priorities } from './sessionBudget.js';
import { activePlan } from './sessionExercises.js';

// Folgeblock (P4.4): ein Entwurf mit begründeten Unterschieden. Er wird nur
// angezeigt — übernommen wird er über POST /plan, wie jeder andere Plan.

export const nextBlockSchema = z
  .object({
    // Wochentag je Tag, null = Tag fällt weg. Fehlt ein Tag, bleibt er wie bisher.
    days: z.record(z.string().max(100), z.enum(WEEKDAY_KEYS).nullable()).default({}),
    equipment: z.array(z.enum(EQUIPMENT_KEYS)).nullable().default(null),
  })
  .strict();

/** Laufstufen: bei der zuletzt bestätigten weitermachen, Rest rückt auf. */
function continueStages(stages, confirmed, weeks) {
  if (!confirmed) return stages;
  const rest = stages.slice(confirmed);
  const offset = stages[confirmed - 1].through_week;
  const next = rest.map((s) => ({ ...s, through_week: s.through_week - offset }));
  next[next.length - 1].through_week = weeks;
  return next;
}

export function draftNextBlock(db, userId, options) {
  const active = activePlan(db, userId);
  if (!active?.schedule) return { status: 409, body: { error: 'no active plan' } };
  const { plan, schedule } = active;
  const today = todayLocal(schedule.timezone);
  const end = addDays(plan.start_date, plan.weeks * 7 - 1);
  if (today < addDays(end, -13)) return { status: 409, body: { error: 'block not ending', available_from: addDays(end, -13) } };

  const changes = [];
  const open = [];
  const change = (kind, text, reason) => changes.push({ kind, text, reason });

  // Gewichte und Haltezeiten: dieselben Regeln wie unter der Woche, ohne die
  // Sperre der letzten beiden Wochen.
  const proposals = v2Proposals(db, userId, active, { week: 1, weeks: plan.weeks + 3 }).filter((p) => p.apply);
  const draft = applyV2Proposals(plan, proposals);
  for (const p of proposals) change('load', `${p.name}: ${p.from} → ${p.to} ${p.unit}`, p.rationale);

  const start = [addDays(end, 1), addDays(mondayOf(today), today === mondayOf(today) ? 0 : 7)].sort().at(-1);
  draft.start_date = start;
  draft.name = /\bBlock \d+$/.test(plan.name) ? plan.name.replace(/\d+$/, (n) => Number(n) + 1) : `${plan.name.slice(0, 180)} · Block 2`;

  const checkpoints = checkpointView(db, userId)?.checkpoints ?? [];
  const last = checkpoints.findLast((c) => c.status === 'done');
  const own = priorities(db, userId, schedule.revision_group);
  if (last?.answers.time === 'zu_viel' || last?.answers.time === 'knapp') {
    const keep = last.answers.time === 'knapp' ? ['A', 'B'] : ['A'];
    for (const day of draft.days) {
      const levels = prioritiesFor(day.exercises, own);
      const removed = day.exercises.filter((e) => e.phase !== 'warmup' && !keep.includes(levels[e.id]));
      if (!removed.length || removed.length === day.exercises.length) continue;
      day.exercises = day.exercises.filter((e) => !removed.includes(e));
      change('time', `${day.name}: ohne ${removed.map((e) => e.name).join(', ')}`, last.answers.time === 'knapp' ? 'Zeit war knapp' : 'Es war zeitlich zu viel');
    }
  }

  const confirmed = userState(db, userId, schedule.revision_group).interval_stages;
  for (const [key, stages] of Object.entries(draft.intervals)) {
    const index = Math.min(confirmed[key] ?? 0, stages.length - 1);
    if (!index) continue;
    draft.intervals[key] = continueStages(stages, index, draft.weeks);
    change('run', `Laufen beginnt mit ${stages[index].rounds} × ${Math.round(stages[index].work_seconds / 60)} min`, 'Zuletzt bestätigte Stufe');
  }

  for (const day of [...draft.days]) {
    const wanted = options.days[day.key];
    if (wanted === undefined || wanted === day.weekday) continue;
    if (wanted === null) {
      draft.days = draft.days.filter((d) => d !== day);
      change('days', `${day.name} entfällt`, 'Verfügbare Tage');
    } else {
      day.weekday = wanted;
      change('days', `${day.name} liegt auf einem anderen Tag`, 'Verfügbare Tage');
    }
  }

  // Zeitvorgaben und Laufstufen gestrichener Übungen dürfen nicht übrig bleiben.
  const left = allPlanExercises(draft);
  const ids = new Set(left.map((e) => e.id));
  const intervals = new Set(left.map((e) => e.interval).filter(Boolean));
  draft.timed_targets = Object.fromEntries(Object.entries(draft.timed_targets).filter(([id]) => ids.has(id)));
  draft.intervals = Object.fromEntries(Object.entries(draft.intervals).filter(([key]) => intervals.has(key)));

  if (options.equipment) {
    const available = new Set([...options.equipment, 'koerpergewicht']);
    const alternatives = new Map(draft.alternatives.map((a) => [a.id, a]));
    for (const day of draft.days) {
      for (const e of day.exercises) {
        if (available.has(e.equipment)) continue;
        const alternative = alternatives.get(e.alternative);
        if (alternative && available.has(alternative.equipment)) {
          open.push(`${e.name} (${day.name}): am Termin die Alternative „${alternative.name}“ wählen.`);
        } else open.push(`${e.name} (${day.name}): kein passendes Gerät und keine Alternative hinterlegt.`);
      }
    }
  }

  const goals = listGoals(db, userId).filter((g) => !g.archived_at && (g.end_date == null || g.end_date >= start));
  const parsed = parsePlan(draft);
  return {
    status: 200,
    body: {
      draft: parsed.success ? parsed.data : draft,
      valid: parsed.success,
      issues: parsed.success ? [] : parsed.issues,
      based_on: active.id,
      changes,
      open,
      goals: goals.map(({ metric, direction, target_min, target_max, unit }) => ({ metric, direction, target_min, target_max, unit })),
      preferences: last?.answers.preferences ?? null,
      checkpoint: last ? { week: last.week, date: last.measured_on ?? last.date } : null,
    },
  };
}
