import { RIR_RULES, WEEKDAY_KEYS } from './planV2.js';

// Kalender und Auflösung einer Trainingseinheit für v2-Pläne. Rein und ohne
// Uhr: das lokale Datum kommt von außen (Server: aus Instant + Zeitzone).
// Differenzen laufen über Gregorianische Tagesnummern, nie über Millisekunden
// lokaler Zeit — Sommerzeit verschiebt so keinen Tag.

/** Tage seit 1970-01-01 für ein Kalenderdatum 'YYYY-MM-DD' (proleptisch gregorianisch). */
export function dayNumber(iso) {
  let [y, m, d] = iso.split('-').map(Number);
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Echtes Kalenderdatum 'YYYY-MM-DD'? Der Roundtrip verwirft 2027-02-29 und 2027-02-31. */
export function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && isoFromDayNumber(dayNumber(value)) === value;
}

/** Umkehrung von dayNumber. */
export function isoFromDayNumber(n) {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function addDays(iso, days) {
  return isoFromDayNumber(dayNumber(iso) + days);
}

/** 0 = Montag … 6 = Sonntag. */
export function weekdayOf(iso) {
  return (((dayNumber(iso) + 3) % 7) + 7) % 7;
}

/** Montag der Woche eines Datums. */
export function mondayOf(iso) {
  return addDays(iso, -weekdayOf(iso));
}

/** Lokales Kalenderdatum eines Zeitpunkts in einer IANA-Zeitzone. */
export function localDateOf(instant, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    instant instanceof Date ? instant : new Date(instant)
  );
}

/** Letzter Plantag (Sonntag der letzten Woche, inklusive). */
export function planEndDate(plan) {
  return addDays(plan.start_date, plan.weeks * 7 - 1);
}

/** Trainingswoche (1…weeks) eines Datums oder null außerhalb des Zeitraums. */
export function trainingWeek(plan, iso) {
  const offset = dayNumber(iso) - dayNumber(plan.start_date);
  if (offset < 0) return null;
  const week = Math.floor(offset / 7) + 1;
  return week > plan.weeks ? null : week;
}

/** Stand des Plans an einem lokalen Datum: before | running | finished. */
export function planPhaseAt(plan, iso) {
  const offset = dayNumber(iso) - dayNumber(plan.start_date);
  if (offset < 0) return { status: 'before', week: null, days_until_start: -offset };
  const week = Math.floor(offset / 7) + 1;
  if (week > plan.weeks) return { status: 'finished', week: null, days_until_start: 0 };
  return { status: 'running', week, days_until_start: 0 };
}

/** Alle Plantermine: weekday-Offsets je Woche, nach Datum sortiert. */
export function planSlots(plan) {
  const days = [...plan.days].sort((a, b) => WEEKDAY_KEYS.indexOf(a.weekday) - WEEKDAY_KEYS.indexOf(b.weekday));
  const slots = [];
  for (let w = 0; w < plan.weeks; w += 1) {
    for (const day of days) {
      slots.push({
        date: addDays(plan.start_date, w * 7 + WEEKDAY_KEYS.indexOf(day.weekday)),
        week: w + 1,
        day_key: day.key,
      });
    }
  }
  return slots;
}

export function slotsOfWeek(plan, week) {
  return planSlots(plan).filter((s) => s.week === week);
}

export function findSlot(plan, date, dayKey) {
  return planSlots(plan).find((s) => s.date === date && s.day_key === dayKey) ?? null;
}

/** Checkpoints als Datum: Sonntag am Ende der jeweiligen Woche. */
export function checkpointDates(plan) {
  return (plan.checkpoints ?? []).map((week) => ({ week, date: addDays(plan.start_date, week * 7 - 1) }));
}

/**
 * Zeitplan an einem lokalen Datum: Status je Termin, laufende Woche und nächster
 * Termin. Dieselbe Regel für Server und Client (offline gecachter Stand am
 * nächsten Tag). „done“ und „active“ kommen aus Sessions und bleiben stehen;
 * Pausen nehmen nur offene Termine heraus — sie zählen weder als Soll noch als verpasst.
 */
export function scheduleAt(view, today) {
  const phase = planPhaseAt(view, today);
  const pauses = view.pauses ?? [];
  const slots = view.slots.map((slot) => {
    if (slot.status === 'done' || slot.status === 'active') return slot;
    let status = 'open';
    if (pauses.some((p) => p.from_date <= slot.date && slot.date <= p.to_date)) status = 'paused';
    else if (phase.status === 'finished' || (phase.week && slot.week < phase.week)) status = 'missed';
    else if (phase.status === 'before' || slot.week > phase.week) status = 'upcoming';
    return { ...slot, status };
  });
  const weekSlots = phase.week ? slots.filter((s) => s.week === phase.week) : [];
  const due = weekSlots.filter((s) => s.status !== 'paused');
  const next =
    weekSlots.find((s) => s.status === 'active') ??
    weekSlots.find((s) => s.status === 'open' && s.date >= today) ??
    weekSlots.find((s) => s.status === 'open') ??
    slots.find((s) => s.status === 'upcoming') ??
    null;
  return {
    ...view,
    today,
    status: phase.status,
    week: phase.week,
    days_until_start: phase.days_until_start,
    slots,
    week_slots: weekSlots,
    week_paused: weekSlots.length > 0 && due.length === 0,
    done_this_week: due.filter((s) => s.status === 'done').length,
    planned_this_week: due.length,
    next_slot: next,
  };
}

export function blockForWeek(plan, week) {
  return plan.blocks.find((b) => b.first <= week && week <= b.last) ?? null;
}

/**
 * Stufe eines Intervalls in einer Woche. Kalender = erste Stufe mit
 * through_week ≥ Woche (Obergrenze). Mit bestätigter Stufe höchstens eine
 * weiter; „Stufe wiederholen“ bleibt auf der bestätigten. Ohne Historie gilt
 * der Kalender (Startzustand der Referenz).
 */
export function intervalStageIndex(plan, key, week, state = {}) {
  const stages = plan.intervals[key] ?? [];
  const calendar = Math.max(0, stages.findIndex((s) => week <= s.through_week));
  const confirmed = state.interval_stages?.[key];
  if (confirmed == null) return calendar;
  if (state.repeat_stage?.includes(key)) return Math.min(calendar, confirmed);
  return Math.min(calendar, confirmed + 1);
}

// ponytail: „intensive Samstagsintervalle“ hat im v2-Schema kein eigenes Feld;
// die Referenz (check.py) nennt das Intervall beim Schlüssel. Ein Feld
// `intense` im nächsten Schema-Stand ersetzt diese Liste.
export const LIGHT_SKIPPED_INTERVALS = new Set(['samstag']);

const clone = (value) => JSON.parse(JSON.stringify(value));

/**
 * Eine Trainingseinheit auflösen — dieselbe Funktion für die Vorschau im
 * Client und die Neuberechnung beim Start auf dem Server.
 * mode: normal | light | short (exklusiv). state (alles optional):
 *   alternatives: [slot_id]       — geplante Alternative statt Original
 *   interval_stages: {key: index} — zuletzt bestätigte Stufe
 *   repeat_stage: [key]           — bestätigte Stufe wiederholen
 *   interval_work: {key: seconds} — gewählte Arbeitszeit (work…max_work)
 * Liefert den Snapshot, den die Session speichert, oder null bei unbekanntem Tag/Woche.
 */
export function resolveSession(plan, { scheduledDate, dayKey, mode = 'normal', state = {} }) {
  const week = trainingWeek(plan, scheduledDate);
  const slotDay = plan.days.find((d) => d.key === dayKey);
  if (week == null || !slotDay) return null;
  const block = blockForWeek(plan, week);
  const source = mode === 'short' ? plan.short_day : slotDay;
  const alternatives = new Set(state.alternatives ?? []);
  const exercises = [];

  for (const original of source.exercises) {
    const useAlternative = original.alternative && alternatives.has(original.id);
    const base = useAlternative ? plan.alternatives.find((a) => a.id === original.alternative) : original;
    const e = clone(base);
    e.slot_id = original.id;
    e.variant_of = useAlternative ? original.id : null;
    e.planned_alternative = original.alternative ?? null;
    e.rir_target = null;
    e.interval_stage = null;
    e.timed = plan.timed_targets[e.id] ? clone(plan.timed_targets[e.id]) : null;

    if (mode === 'light' && LIGHT_SKIPPED_INTERVALS.has(e.interval)) continue;
    if (e.phase === 'main' && mode !== 'short') {
      e.sets = Math.max(1, Math.min(e.sets, block.set_cap ?? 20) - (mode === 'light' ? 1 : 0));
      if (RIR_RULES.includes(e.rule)) e.rir_target = mode === 'light' ? [3, 4] : [...block.rir];
    }
    if (e.interval) {
      const stages = plan.intervals[e.interval];
      const index = intervalStageIndex(plan, e.interval, week, state);
      const stage = stages[index];
      const wanted = Number(state.interval_work?.[e.interval]);
      const work = Number.isInteger(wanted) && wanted >= stage.work_seconds && wanted <= stage.max_work_seconds
        ? wanted
        : stage.work_seconds;
      e.interval_stage = {
        key: e.interval,
        index,
        count: stages.length,
        calendar_index: intervalStageIndex(plan, e.interval, week),
        through_week: stage.through_week,
        rounds: stage.rounds,
        work_seconds: work,
        min_work_seconds: stage.work_seconds,
        max_work_seconds: stage.max_work_seconds,
        recovery_seconds: stage.recovery_seconds,
        goal_meters: stage.goal_meters,
      };
      // Zeitvorgabe überschreibt den Startwert; enthält auch die letzte Gehphase.
      e.target_seconds = stage.rounds * (work + stage.recovery_seconds);
    }
    exercises.push(e);
  }

  return {
    schema_version: 2,
    plan_name: plan.name,
    scheduled_date: scheduledDate,
    week,
    weeks: plan.weeks,
    day_key: dayKey,
    mode,
    block: clone(block),
    day: {
      key: slotDay.key,
      source_key: source.key,
      name: source.name,
      focus: source.focus,
      weekday: slotDay.weekday,
      minutes: [...source.minutes],
    },
    exercises,
  };
}
