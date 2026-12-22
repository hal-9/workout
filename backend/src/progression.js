import { applyProposals, deloadWeek, evaluatePlan, unavailableKey } from 'shared/progression';
import { equipmentKey } from 'shared/equipment';
import { allPlanExercises } from 'shared/exerciseProgress';
import { activePlan, NOT_LIGHT, parseSnapshot } from './sessionExercises.js';
import { applyV2Proposals, evaluateV2Exercise } from 'shared/progressionV2';
import { blockForWeek, parsePlan, planPhaseAt } from 'shared';
import { createRevision, currentRevision, todayLocal } from './planSchedule.js';

const HISTORY_LIMIT = 8; // reicht für after_success bis 8
const TZ = 'Europe/Berlin'; // Wochengrenze wie im Scheduler

// 'YYYY-MM-DD' in Berliner Zeit — Vergleiche laufen als String, keine TZ-Mathematik beim Lesen.
export function localDay(nowMs = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowMs);
}

/** Nächster Montag (Berlin) als 'YYYY-MM-DD'. Am Montag selbst ist ein Snooze bis dahin abgelaufen. */
export function nextMondayKey(nowMs = Date.now()) {
  const today = new Date(`${localDay(nowMs)}T00:00:00Z`);
  const weekdayIdx = (today.getUTCDay() + 6) % 7; // 0 = Montag
  today.setUTCDate(today.getUTCDate() + (7 - weekdayIdx));
  return today.toISOString().slice(0, 10);
}

// Letzte beendete Sessions mit Sätzen, älteste zuerst — über alle Plan-
// Versionen (Übungs-Id ist stabil), damit ein Plan-Edit oder ein übernommener
// Vorschlag die Serie nicht zurücksetzt. Ob eine Session zum aktuellen Ziel
// passt, entscheidet `sessionQualifies` gegen den aktuellen Plan. Leichte
// Versionen zählen nicht. Eigene Abfrage statt finishedSessions: die Progression
// braucht set_type (Aufwärmsätze zählen nicht), die Rekorde bisher nicht.
function recentSessions(db, userId) {
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.finished_at,
              sl.exercise_id, sl.set_number, sl.reps, sl.weight_kg, sl.duration_s,
              sl.set_type, sl.superset_group
       FROM sessions s
       JOIN set_logs sl ON sl.session_id = s.id
       WHERE s.user_id = ? AND s.status = 'finished'
         AND ${NOT_LIGHT}
       ORDER BY s.finished_at ASC, s.id ASC, sl.set_number ASC`
    )
    .all(userId);

  const sessions = new Map();
  for (const row of rows) {
    if (!sessions.has(row.session_id)) {
      sessions.set(row.session_id, {
        session_id: row.session_id,
        finished_at: row.finished_at,
        setsByExercise: new Map(),
      });
    }
    const bucket = sessions.get(row.session_id).setsByExercise;
    if (!bucket.has(row.exercise_id)) bucket.set(row.exercise_id, []);
    bucket.get(row.exercise_id).push({
      set_number: row.set_number,
      reps: row.reps,
      weight_kg: row.weight_kg,
      duration_s: row.duration_s,
      set_type: row.set_type ?? 'working',
      superset_group: row.superset_group,
    });
  }

  return [...sessions.values()].slice(-HISTORY_LIMIT);
}

function unavailableSet(db, userId) {
  return new Set(
    db
      .prepare('SELECT equipment, weight_kg FROM unavailable_weights WHERE user_id = ?')
      .all(userId)
      .map((r) => `${r.equipment}|${r.weight_kg}`)
  );
}

// --- v2: eigene Regeln je Übung, Grundlage ist die letzte normale Einheit ---

function lastNormalByExercise(db, userId, revisionGroup) {
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.finished_at, s.resolved_json,
              sl.exercise_id, sl.set_number, sl.reps, sl.weight_kg, sl.duration_s, sl.load_kg, sl.set_type,
              er.rir
       FROM sessions s
       JOIN set_logs sl ON sl.session_id = s.id
       LEFT JOIN exercise_rpe er ON er.session_id = s.id AND er.exercise_id = sl.exercise_id
       WHERE s.user_id = ? AND s.status = 'finished' AND s.revision_group = ? AND ${NOT_LIGHT}
       ORDER BY s.finished_at ASC, s.id ASC, sl.set_number ASC`
    )
    .all(userId, revisionGroup);
  const byExercise = new Map();
  const slotVariant = new Map(); // slot_id → zuletzt ausgeführte Variante
  const snapshots = new Map();
  for (const row of rows) {
    if (!snapshots.has(row.session_id)) {
      const snap = parseSnapshot(row.resolved_json);
      snapshots.set(row.session_id, new Map((snap?.exercises ?? []).map((e) => [e.id, e])));
      for (const e of snap?.exercises ?? []) slotVariant.set(e.slot_id, e.id);
    }
    const snapExercise = snapshots.get(row.session_id).get(row.exercise_id);
    if (!snapExercise) continue;
    let entry = byExercise.get(row.exercise_id);
    if (!entry || entry.session_id !== row.session_id) {
      entry = { session_id: row.session_id, finished_at: row.finished_at, snapshot: snapExercise, rir: row.rir, sets: [] };
      byExercise.set(row.exercise_id, entry);
    }
    entry.sets.push({
      set_number: row.set_number,
      reps: row.reps,
      weight_kg: row.weight_kg,
      duration_s: row.duration_s,
      load_kg: row.load_kg,
      set_type: row.set_type ?? 'working',
    });
  }
  return { byExercise, slotVariant };
}

/** `at` überschreibt Woche und Länge — für den Folgeblock gilt die Schlusssperre nicht. */
export function v2Proposals(db, userId, row, at = null) {
  const { plan, schedule } = row;
  const phase = planPhaseAt(plan, todayLocal(schedule.timezone));
  const week = at?.week ?? phase.week ?? 0;
  const { byExercise, slotVariant } = lastNormalByExercise(db, userId, schedule.revision_group);
  const unavailable = unavailableSet(db, userId);
  const current = new Map(allPlanExercises(plan).map((e) => [e.id, e]));
  const proposals = [];
  for (const [id, last] of byExercise) {
    const planExercise = current.get(id);
    if (!planExercise) continue;
    // Variantenwechsel: der Slot lief zuletzt mit einer anderen Übung.
    if (slotVariant.get(last.snapshot.slot_id) !== id) continue;
    const exercise = {
      ...planExercise,
      sets: last.snapshot.sets,
      rir_target: last.snapshot.rir_target,
      timed: plan.timed_targets[id] ?? null,
    };
    const proposal = evaluateV2Exercise(exercise, last, {
      dumbbells: plan.dumbbells_kg,
      unavailable,
      week,
      weeks: at?.weeks ?? plan.weeks,
    });
    if (!proposal) continue;
    // Schon übernommen (Plan steht bereits höher): nicht noch einmal anbieten.
    if (proposal.field === 'default_weight_kg' && Number(planExercise.default_weight_kg) >= proposal.to) continue;
    if (proposal.field === 'timed_targets.weight_kg' && Number(exercise.timed?.weight_kg) >= proposal.to) continue;
    proposals.push({
      ...proposal,
      type: proposal.kind,
      sessions_in_streak: 1,
      evidence: [{ session_id: last.session_id, finished_at: last.finished_at, sets: last.sets }],
      rir: last.rir,
    });
  }
  return proposals;
}

/** Vorschläge der heute gültigen Plan-Version (v1 oder v2), ohne Snooze-Filter. */
function proposalsFor(db, userId, row) {
  if (row.schema_version === 2 && row.schedule) return v2Proposals(db, userId, row);
  return evaluatePlan(row.plan, recentSessions(db, userId), unavailableSet(db, userId));
}

export function buildProposalsForUser(db, userId) {
  const row = activePlan(db, userId);
  if (!row) return null;
  const { plan } = row;

  if (row.schema_version === 2 && row.schedule) {
    const today = localDay();
    db.prepare('DELETE FROM progression_snoozes WHERE user_id = ? AND until_date <= ?').run(userId, today);
    const snoozed = new Set(
      db.prepare('SELECT exercise_id FROM progression_snoozes WHERE user_id = ?').all(userId).map((r) => r.exercise_id)
    );
    const week = planPhaseAt(plan, todayLocal(row.schedule.timezone)).week;
    const block = week ? blockForWeek(plan, week) : null;
    return {
      plan_id: row.id,
      plan_name: plan.name,
      schema_version: 2,
      proposals: proposalsFor(db, userId, row).filter((p) => !snoozed.has(p.exercise_id)),
      deload: null,
      // Woche mit review: Erholung prüfen und Entlastung (leicht) anbieten.
      review: block?.review ? { week, final: week === plan.weeks } : null,
    };
  }

  const sessions = recentSessions(db, userId);
  const planStartMs = Date.parse(`${row.created_at.replace(' ', 'T')}Z`);

  const today = localDay();
  db.prepare('DELETE FROM progression_snoozes WHERE user_id = ? AND until_date <= ?').run(userId, today);
  const snoozed = new Set(
    db
      .prepare('SELECT exercise_id FROM progression_snoozes WHERE user_id = ?')
      .all(userId)
      .map((r) => r.exercise_id)
  );

  return {
    plan_id: row.id,
    plan_name: plan.name,
    proposals: evaluatePlan(plan, sessions, unavailableSet(db, userId)).filter((p) => !snoozed.has(p.exercise_id)),
    deload: deloadWeek(plan, Number.isNaN(planStartMs) ? null : planStartMs, Date.now()),
  };
}

/**
 * Verschiebt Vorschläge bis zum nächsten Montag. Nur Übungen mit offenem Vorschlag
 * werden verschoben — sonst wäre die Zeile ein Platzhalter für nichts.
 */
export function snoozeProposalsForUser(db, userId, exerciseIds) {
  const row = activePlan(db, userId);
  if (!row) return { error: 'no active plan' };

  const open = new Set(proposalsFor(db, userId, row).map((p) => p.exercise_id));
  const matching = exerciseIds.filter((id) => open.has(id));
  if (!matching.length) return { error: 'no matching proposals' };

  const until = nextMondayKey();
  const stmt = db.prepare(
    `INSERT INTO progression_snoozes (user_id, exercise_id, until_date) VALUES (?, ?, ?)
     ON CONFLICT (user_id, exercise_id) DO UPDATE SET until_date = excluded.until_date`
  );
  db.transaction(() => {
    for (const id of matching) stmt.run(userId, id, until);
  })();

  return { snoozed_until: until, exercise_ids: matching };
}

/**
 * Wendet die Vorschläge für die genannten Übungen an und legt eine neue
 * Plan-Version an. Die Werte werden serverseitig neu berechnet — der Client
 * schickt nur, welche Übungen er übernehmen will.
 */
export function applyProposalsForUser(db, userId, exerciseIds) {
  const row = activePlan(db, userId);
  if (!row) return { error: 'no active plan' };

  const { plan } = row;
  const all = proposalsFor(db, userId, row);

  const wanted = new Set(exerciseIds);
  const applied = all.filter((proposal) => wanted.has(proposal.exercise_id) && proposal.apply !== false);
  if (!applied.length) return { error: 'no matching proposals' };

  if (row.schema_version === 2 && row.schedule) {
    const nextPlan = applyV2Proposals(plan, applied);
    const parsed = parsePlan(nextPlan);
    if (!parsed.success) return { error: 'invalid result' };
    const current = currentRevision(db, userId, row.schedule.revision_group);
    const clearSnooze = db.prepare('DELETE FROM progression_snoozes WHERE user_id = ? AND exercise_id = ?');
    for (const proposal of applied) clearSnooze.run(userId, proposal.exercise_id);
    return { plan_id: createRevision(db, userId, current, parsed.data), applied };
  }

  const nextPlan = applyProposals(plan, applied);

  const planId = db.transaction(() => {
    const clearSnooze = db.prepare('DELETE FROM progression_snoozes WHERE user_id = ? AND exercise_id = ?');
    for (const proposal of applied) clearSnooze.run(userId, proposal.exercise_id);
    db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
    const info = db
      .prepare(
        'INSERT INTO plans (user_id, name, schema_version, json_payload, active) VALUES (?, ?, ?, ?, 1)'
      )
      .run(userId, nextPlan.name, nextPlan.schema_version, JSON.stringify(nextPlan));
    return info.lastInsertRowid;
  })();

  return { plan_id: planId, applied };
}

/**
 * „Hab ich nicht": das vorgeschlagene Gewicht der Übung gibt es nicht. Der
 * Server nimmt das Gewicht aus dem eigenen Vorschlag — der Client schickt nur
 * die Übung. Danach schlägt die Progression eine Wiederholung mehr vor.
 */
export function markUnavailableForUser(db, userId, exerciseId) {
  const row = activePlan(db, userId);
  if (!row) return { error: 'no active plan' };

  const { plan } = row;
  const proposal = proposalsFor(db, userId, row).find(
    (p) => p.exercise_id === exerciseId && (p.field === 'default_weight_kg' || p.field === 'timed_targets.weight_kg')
  );
  if (!proposal) return { error: 'no matching proposals' };

  const exercise = allPlanExercises(plan).find((e) => e.id === exerciseId);
  const equipment = equipmentKey(exercise);
  db.prepare('INSERT OR IGNORE INTO unavailable_weights (user_id, equipment, weight_kg) VALUES (?, ?, ?)').run(
    userId,
    equipment,
    proposal.to
  );
  return { equipment, weight_kg: proposal.to };
}

export function listUnavailableForUser(db, userId) {
  return db
    .prepare('SELECT equipment, weight_kg FROM unavailable_weights WHERE user_id = ? ORDER BY equipment, weight_kg')
    .all(userId);
}

export function removeUnavailableForUser(db, userId, equipment, weightKg) {
  return db
    .prepare('DELETE FROM unavailable_weights WHERE user_id = ? AND equipment = ? AND weight_kg = ?')
    .run(userId, equipment, weightKg).changes;
}
