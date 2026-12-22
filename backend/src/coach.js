import crypto from 'node:crypto';
import { z } from 'zod';
import { addDays, weekdayOf } from 'shared';
import { consents } from './consents.js';
import { MODEL } from './evaluation.js';
import { generateJson } from './gemini.js';
import { readDays } from './health.js';
import { nowMs, todayLocal } from './planSchedule.js';
import { slotsBetween } from './planV2Sessions.js';
import { parseAdaptations } from './sessionExercises.js';
import { buildWeekReport } from './weekReport.js';

// Regelbasierter Coach (P4.4). Fakten und Vorschläge entstehen hier aus Zahlen;
// ein Sprachmodell darf sie höchstens sortieren und einleiten. Ohne KI, ohne
// Einwilligung oder bei Fehlern bleibt genau dieser Text stehen.

const DAY_PLURAL = ['Montage', 'Dienstage', 'Mittwoche', 'Donnerstage', 'Freitage', 'Samstage', 'Sonntage'];
const WINDOW = 4;
const MIN_PER_GROUP = 4;
const de = (v) => String(v).replace('.', ',');

function decisions(db, userId) {
  return new Map(db.prepare('SELECT fact_id, decision, answer, until FROM coach_decisions WHERE user_id = ?').all(userId).map((r) => [r.fact_id, r]));
}

function shortenedInfo(session) {
  const adaptations = parseAdaptations(session.adaptations_json);
  const readiness = session.readiness_json ? JSON.parse(session.readiness_json) : null;
  const shortened = session.mode === 'short' || Boolean(adaptations?.budget);
  // Ein gewähltes Zeitbudget ist ein dokumentierter Zeitgrund, „Kurz“ allein nicht.
  const timeReason = Boolean(adaptations?.budget) || (readiness?.time_available_min != null && readiness.time_available_min <= 45);
  return { shortened, timeReason };
}

/** „Drei der letzten vier Montage gekürzt“ — nur mit vier erledigten, vergleichbaren Terminen. */
function weekdayFacts(db, userId, to, decided) {
  const slots = slotsBetween(db, userId, addDays(to, -70), to).filter((s) => s.status === 'done');
  const sessions = db.prepare('SELECT id, mode, adaptations_json, readiness_json FROM sessions WHERE id = ? AND user_id = ?');
  const facts = [];
  for (const [weekday, list] of Map.groupBy(slots, (s) => weekdayOf(s.date))) {
    const last = list.slice(-WINDOW);
    if (last.length < WINDOW) continue;
    const info = last.map((s) => shortenedInfo(sessions.get(s.session_id, userId)));
    const short = info.filter((i) => i.shortened);
    if (short.length < 3) continue;
    const id = `weekday:${weekday}:${last.at(-1).date}`;
    const answer = decided.get(id)?.answer ?? null;
    const isTime = answer === 'zeit' || short.every((i) => i.timeReason);
    const base = {
      id,
      category: 'consistency',
      period: { from: last[0].date, to: last.at(-1).date },
      n: WINDOW,
      values: { shortened: short.length, of: WINDOW },
    };
    const count = `${short.length} der letzten ${WINDOW} ${DAY_PLURAL[weekday]} hast du gekürzt`;
    if (isTime) {
      facts.push({
        ...base,
        rule_id: 'weekday_time',
        text: `${count}, weil die Zeit knapp war. Lege fest, was an dem Tag zuerst wegfallen darf, oder plane ihn kürzer.`,
        action: { id: 'set_priorities', label: 'Prioritäten festlegen' },
      });
    } else if (!answer) {
      facts.push({
        ...base,
        rule_id: 'weekday_ask',
        text: `${count}. Woran lag es?`,
        action: { id: 'answer_reason', label: 'Antworten', options: ['zeit', 'erholung', 'anderes'] },
      });
    }
  }
  return facts;
}

/** Schlaf und Trainingsart: vorsichtig, nur ab vier Einheiten je Gruppe, nie als Ursache. */
function sleepFact(db, userId, to) {
  const from = addDays(to, -83);
  const sleep = new Map(
    readDays(db, userId, from, to).filter((d) => d.metrics.sleep_min).map((d) => [d.local_date, d.metrics.sleep_min.value])
  );
  const sorted = [...sleep.values()].sort((a, b) => a - b);
  if (sorted.length < MIN_PER_GROUP * 2) return null;
  const median = sorted[Math.floor(sorted.length / 2)];
  const done = slotsBetween(db, userId, from, to).filter((s) => s.status === 'done' && sleep.has(s.date));
  const groups = { less: done.filter((s) => sleep.get(s.date) < median), more: done.filter((s) => sleep.get(s.date) >= median) };
  if (groups.less.length < MIN_PER_GROUP || groups.more.length < MIN_PER_GROUP) return null;
  const reduced = (list) => list.filter((s) => s.mode && s.mode !== 'normal').length;
  const [a, b] = [reduced(groups.less), reduced(groups.more)];
  if (a / groups.less.length - b / groups.more.length < 0.3) return null;
  return {
    id: `sleep:${to}`,
    rule_id: 'sleep_pattern',
    category: 'health',
    period: { from, to },
    n: done.length,
    values: { less: { reduced: a, n: groups.less.length }, more: { reduced: b, n: groups.more.length } },
    text: `Nach kürzeren Nächten hast du ${a} von ${groups.less.length} Einheiten leicht oder kurz trainiert, sonst ${b} von ${groups.more.length}. Das ist eine Beobachtung, keine Ursache.`,
    action: null,
  };
}

/** Alle Fakten einer Woche, deterministisch sortiert. Fehlen Daten, fehlt der Fakt. */
export function weekFacts(db, userId, monday) {
  const report = buildWeekReport(db, userId, monday);
  const today = todayLocal();
  const to = report.sunday < today ? report.sunday : today;
  const period = { from: monday, to };
  const decided = decisions(db, userId);
  const facts = [];
  const { plan, metrics } = report;

  if (plan && plan.planned > 0) {
    const all = plan.done >= plan.planned;
    facts.push({
      id: `plan:${monday}`,
      rule_id: all ? 'plan_complete' : 'plan_progress',
      category: 'consistency',
      period,
      n: plan.planned,
      values: { done: plan.done, planned: plan.planned },
      text: all ? `Alle ${plan.planned} Termine geschafft.` : `${plan.done} von ${plan.planned} Terminen geschafft.`,
      action: null,
    });
  } else if (plan?.all_paused) {
    facts.push({ id: `pause:${monday}`, rule_id: 'week_paused', category: 'consistency', period, n: plan.paused, values: {}, text: 'Diese Woche war Pause.', action: null });
  }
  for (const s of report.strength) {
    facts.push({
      id: `strength:${s.exercise_id}:${s.dates[1]}`,
      rule_id: `strength_${s.kind}`,
      category: 'strength',
      period: { from: s.dates[0], to: s.dates[1] },
      n: 2,
      values: { exercise_id: s.exercise_id },
      text: `${s.text}.`,
      action: null,
    });
  }
  const protein = metrics.protein_g;
  if (protein.goal && protein.goal.recorded >= 3) {
    facts.push({
      id: `protein:${monday}`,
      rule_id: 'protein_goal',
      category: 'health',
      period,
      n: protein.goal.recorded,
      values: { hit: protein.goal.hit, recorded: protein.goal.recorded },
      text: `Proteinziel an ${protein.goal.text} erreicht.`,
      action: null,
    });
  }
  if (metrics.weight_kg.comparable) {
    const { change, n } = metrics.weight_kg;
    facts.push({
      id: `weight:${monday}`,
      rule_id: 'weight_change',
      category: 'health',
      period,
      n,
      values: { change },
      text: `Gewicht im Wochenmittel ${change > 0 ? '+' : change < 0 ? '−' : '±'}${de(Math.abs(Math.round(change * 10) / 10))} kg zur Vorwoche.`,
      action: null,
    });
  }
  facts.push(...weekdayFacts(db, userId, to, decided));
  const sleep = sleepFact(db, userId, to);
  if (sleep) facts.push(sleep);

  return facts.filter((f) => {
    const d = decided.get(f.id);
    if (!d || d.decision === 'answered') return true;
    return d.decision === 'later' && d.until <= today;
  });
}

export const decisionSchema = z
  .object({
    fact_id: z.string().min(1).max(120),
    decision: z.enum(['dismissed', 'later', 'answered']),
    answer: z.enum(['zeit', 'erholung', 'anderes']).optional(),
  })
  .strict()
  .refine((d) => (d.decision === 'answered') === Boolean(d.answer), { path: ['answer'], message: 'Antwort fehlt oder passt nicht' });

/** Entscheidung merken — ändert nie Plan, Ziele oder Messwerte. */
export function saveDecision(db, userId, { fact_id, decision, answer }) {
  db.prepare(
    `INSERT INTO coach_decisions (user_id, fact_id, decision, answer, until) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, fact_id) DO UPDATE SET decision = excluded.decision, answer = excluded.answer,
       until = excluded.until, updated_at = datetime('now')`
  ).run(userId, fact_id, decision, answer ?? null, decision === 'later' ? addDays(todayLocal(), 7) : null);
}

// ---- Optionale Formulierung ----

const SYSTEM = `Du leitest eine Trainingswoche in einem kurzen deutschen Satz ein und sortierst Fakten nach Wichtigkeit.
Du bekommst Fakten nur als id, Kategorie und Regel, ohne Zahlen. Antworte als JSON:
intro: ein Satz, per Du, höchstens 90 Zeichen, ruhig und konkret, ohne Ziffern, ohne medizinische Aussagen, ohne Versprechen.
order: die ids aller Fakten, wichtigste zuerst. Erfinde keine ids.`;
const SCHEMA = {
  type: 'OBJECT',
  required: ['intro', 'order'],
  properties: { intro: { type: 'STRING' }, order: { type: 'ARRAY', items: { type: 'STRING' } } },
};
const TEXT_TIMEOUT_MS = 10000;

/** Was ein Modell sehen darf: Kürzel, Kategorie, Regel, Stichprobe. Keine Werte, Texte oder Rohdaten. */
export function allowedFacts(facts, granted) {
  return facts
    .filter((f) => f.category !== 'health' || granted.health_context)
    .map((f, i) => ({ id: `f${i + 1}`, category: f.category, rule: f.rule_id, n: f.n }));
}

const hashFacts = (sent) => crypto.createHash('sha256').update(JSON.stringify(sent)).digest('hex').slice(0, 16);

function checkedText(raw, sent) {
  const intro = typeof raw?.intro === 'string' ? raw.intro.trim() : '';
  const ids = new Set(sent.map((f) => f.id));
  const order = Array.isArray(raw?.order) ? [...new Set(raw.order)] : [];
  // Ziffern im Text wären Zahlen, die kein geprüfter Code gerechnet hat.
  if (!intro || intro.length > 120 || /\d/.test(intro) || !order.length || order.some((id) => !ids.has(id))) return null;
  return { intro, order: [...order, ...[...ids].filter((id) => !order.includes(id))] };
}

/** Wochentext: Regeln immer, KI-Einleitung nur mit gültigem, passendem gespeichertem Text. */
export function coachWeek(db, userId, monday) {
  const facts = weekFacts(db, userId, monday);
  const granted = consents(db, userId);
  const sent = allowedFacts(facts, granted);
  const base = { monday, facts, source: 'rules', intro: null, consents: granted };
  if (!granted.weekly_ai) return base;
  const row = db.prepare('SELECT facts_hash, text_json FROM coach_texts WHERE user_id = ? AND period_key = ?').get(userId, `week:${monday}`);
  if (!row || row.facts_hash !== hashFacts(sent)) return base;
  const { intro, order } = JSON.parse(row.text_json);
  const visible = facts.filter((f) => f.category !== 'health' || granted.health_context);
  const byShortId = new Map(visible.map((f, i) => [`f${i + 1}`, f]));
  const ordered = order.map((id) => byShortId.get(id));
  return { ...base, source: 'ai', intro, facts: [...ordered, ...facts.filter((f) => !ordered.includes(f))] };
}

/** Auf ausdrücklichen Wunsch formulieren lassen. Jeder Fehler endet beim Regeltext. */
export async function requestWeekText(db, userId, monday) {
  const granted = consents(db, userId);
  const sent = allowedFacts(weekFacts(db, userId, monday), granted);
  if (granted.weekly_ai && process.env.GEMINI_API_KEY && sent.length) {
    try {
      const raw = await generateJson({
        model: MODEL, system: SYSTEM, content: { facts: sent }, schema: SCHEMA, maxOutputTokens: 400, timeoutMs: TEXT_TIMEOUT_MS,
      });
      const text = checkedText(raw, sent);
      // Während des Aufrufs widerrufen? Dann wird nichts gespeichert.
      if (text && consents(db, userId).weekly_ai) {
        db.prepare(
          `INSERT INTO coach_texts (user_id, period_key, facts_hash, text_json) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id, period_key) DO UPDATE SET facts_hash = excluded.facts_hash, text_json = excluded.text_json, created_at = ?`
        ).run(userId, `week:${monday}`, hashFacts(sent), JSON.stringify(text), new Date(nowMs()).toISOString());
      }
    } catch {
      /* Regeltext bleibt */
    }
  }
  return coachWeek(db, userId, monday);
}
