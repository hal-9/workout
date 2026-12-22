import { addDays, dayNumber, mondayOf } from 'shared';
import { MILESTONES, evaluateMilestones } from 'shared/milestones';
import { todayLocal } from './planSchedule.js';
import { slotsBetween } from './planV2Sessions.js';
import { sessionContents } from './sessionExercises.js';
import { runs, sessionsBetween } from './weekReport.js';

const FIRST_DAY = '2000-01-01';
const NEW_FOR_DAYS = 7;

function milestoneInput(db, userId, today) {
  const sessions = sessionsBetween(db, userId, FIRST_DAY, today);
  const start = sessions[0]?.local_date ?? today;
  const slots = slotsBetween(db, userId, FIRST_DAY, today);
  const thisMonday = mondayOf(today);

  const slotsByWeek = Map.groupBy(slots, (s) => mondayOf(s.date));
  const daysByWeek = Map.groupBy(sessions, (s) => mondayOf(s.local_date));
  const weeks = [];
  for (let monday = mondayOf(start); monday < thisMonday; monday = addDays(monday, 7)) {
    const due = (slotsByWeek.get(monday) ?? []).filter((s) => s.status !== 'paused');
    const planned = slotsByWeek.get(monday)?.length ?? 0;
    const trained = new Set((daysByWeek.get(monday) ?? []).map((s) => s.local_date)).size;
    weeks.push({
      monday,
      paused: planned > 0 && due.length === 0,
      // Mit Plan drei Viertel der Termine, ohne feste Termine zwei Trainingstage.
      met: planned > 0 ? due.filter((s) => s.status === 'done').length >= Math.ceil(due.length * 0.75) : trained >= 2,
    });
  }

  const logs = db.prepare(
    "SELECT exercise_id, reps FROM set_logs WHERE session_id = ? AND reps > 0 AND COALESCE(set_type, 'working') != 'warmup' AND COALESCE(band_count, 0) = 0"
  );
  const sets = sessions.flatMap((s) => {
    const { exercises } = sessionContents(db, s);
    return logs.all(s.id).map((l) => ({ date: s.local_date, reps: l.reps, exercise: exercises.get(l.exercise_id) }));
  });
  const measurements = db
    .prepare('SELECT local_date AS date, pushups, pullups, longest_run_min AS continuous_min FROM measurements WHERE user_id = ? AND local_date <= ?')
    .all(userId, today);
  const pauses = db
    .prepare('SELECT id, revision_group, from_date, to_date FROM plan_pauses WHERE user_id = ? AND to_date < ?')
    .all(userId, today)
    .map((p) => ({ ...p, paused_slots: slots.filter((s) => s.revision_group === p.revision_group && s.date >= p.from_date && s.date <= p.to_date && s.status === 'paused').length }));
  const blocks = db
    .prepare("SELECT revision_group AS id, start_date, weeks FROM plan_schedules WHERE user_id = ? AND state IN ('active', 'finished') GROUP BY revision_group")
    .all(userId)
    .map((b) => {
      const due = slots.filter((s) => s.revision_group === b.id && s.status !== 'paused');
      return { id: b.id, end_date: addDays(b.start_date, b.weeks * 7 - 1), done: due.filter((s) => s.status === 'done').length, planned: due.length };
    })
    .filter((b) => b.end_date < today);

  return {
    sessions: sessions.map((s) => ({ date: s.local_date, mode: s.mode })),
    weeks,
    sets,
    measurements,
    runs: [...runs(db, sessions).filter((r) => r.complete), ...measurements.filter((m) => m.continuous_min != null)],
    pauses,
    blocks,
  };
}

/**
 * Bei jedem Abruf neu bewertet: Verworfenes verschwindet, Doppeltes gibt es
 * wegen des Schlüssels nicht. Nie eine Push-Nachricht; „neu“ ist nur, was in
 * den letzten sieben Tagen erreicht und noch nicht gesehen wurde.
 */
export function syncMilestones(db, userId) {
  const today = todayLocal();
  const current = evaluateMilestones(milestoneInput(db, userId, today));
  const keys = new Set(current.map((m) => `${m.rule}|${m.period}`));
  db.transaction(() => {
    for (const row of db.prepare('SELECT rule, period FROM milestones WHERE user_id = ?').all(userId)) {
      if (!keys.has(`${row.rule}|${row.period}`)) {
        db.prepare('DELETE FROM milestones WHERE user_id = ? AND rule = ? AND period = ?').run(userId, row.rule, row.period);
      }
    }
    for (const m of current) {
      db.prepare(
        `INSERT INTO milestones (user_id, rule, period, achieved_on) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, rule, period) DO UPDATE SET achieved_on = excluded.achieved_on`
      ).run(userId, m.rule, m.period, m.achieved_on);
    }
  })();
  const rows = db
    .prepare('SELECT rule, period, achieved_on, seen_at FROM milestones WHERE user_id = ? ORDER BY achieved_on DESC, rule')
    .all(userId);
  return {
    achieved: rows.map((r) => ({
      rule: r.rule,
      period: r.period,
      label: MILESTONES[r.rule].label,
      achieved_on: r.achieved_on,
      is_new: !r.seen_at && dayNumber(today) - dayNumber(r.achieved_on) < NEW_FOR_DAYS,
    })),
    open: Object.keys(MILESTONES).filter((rule) => !rows.some((r) => r.rule === rule)).map((rule) => ({ rule, label: MILESTONES[rule].label })),
  };
}

export function markMilestonesSeen(db, userId) {
  db.prepare("UPDATE milestones SET seen_at = COALESCE(seen_at, datetime('now')) WHERE user_id = ?").run(userId);
}
