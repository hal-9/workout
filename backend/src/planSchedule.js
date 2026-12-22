import { localDateOf, planEndDate, planPhaseAt, V2_TIMEZONE } from 'shared';

// Zeitplan der v2-Pläne. Eine Zeile je Plan-Revision (plan_schedules);
// revision_group hält die Revisionen eines Plans zusammen. Der Wechsel von
// „vorgemerkt“ zu „aktiv“ passiert beim ersten Serverzugriff ab dem lokalen
// Starttag — ohne Cron, in einer Transaktion für alle Active-Flags.

/** Feature-Flag: PLAN_V2_WRITES=off schaltet v2-Schreibzugriffe ab, Daten bleiben. */
export function v2WritesEnabled() {
  return process.env.PLAN_V2_WRITES !== 'off';
}

/** Uhr für Tests: TEST_NOW (ISO) gilt nur in NODE_ENV=test. */
export function nowMs() {
  if (process.env.NODE_ENV === 'test' && process.env.TEST_NOW) return Date.parse(process.env.TEST_NOW);
  return Date.now();
}

export function todayLocal(timeZone = V2_TIMEZONE, now = nowMs()) {
  return localDateOf(now, timeZone);
}

function parsePlanRow(row) {
  if (!row) return null;
  try {
    return JSON.parse(row.json_payload);
  } catch {
    return null;
  }
}

/**
 * Vorgemerkte Pläne aktivieren, abgelaufene abschließen. Idempotent; läuft vor
 * jedem Lesen des aktiven Plans. Abgelaufene Pläne bleiben sichtbar (Historie),
 * werden aber nie wieder trainierbar oder automatisch wiederholt.
 */
export function syncSchedules(db, userId, now = nowMs()) {
  const rows = db
    .prepare(
      `SELECT ps.*, p.json_payload FROM plan_schedules ps JOIN plans p ON p.id = ps.plan_id
       WHERE ps.user_id = ? AND ps.state IN ('pending', 'active') ORDER BY ps.plan_id ASC`
    )
    .all(userId);
  if (!rows.length) return;

  db.transaction(() => {
    for (const row of rows) {
      const plan = parsePlanRow(row);
      if (!plan) continue;
      const today = todayLocal(row.timezone, now);
      const phase = planPhaseAt(plan, today).status;
      if (row.state === 'active' && phase === 'finished') {
        db.prepare("UPDATE plan_schedules SET state = 'finished' WHERE plan_id = ?").run(row.plan_id);
      }
      if (row.state === 'pending' && phase !== 'before') {
        // Fällig: alle anderen Pläne des Nutzers deaktivieren, diesen aktivieren.
        db.prepare('UPDATE plans SET active = 0 WHERE user_id = ?').run(userId);
        db.prepare('UPDATE plans SET active = 1 WHERE id = ?').run(row.plan_id);
        db.prepare(
          `UPDATE plan_schedules SET state = 'finished'
           WHERE user_id = ? AND state = 'active' AND revision_group != ?`
        ).run(userId, row.revision_group);
        db.prepare('UPDATE plan_schedules SET state = ? WHERE plan_id = ?').run(
          phase === 'finished' ? 'finished' : 'active',
          row.plan_id
        );
      }
    }
  })();
}

export function scheduleForPlan(db, planId) {
  return db.prepare('SELECT * FROM plan_schedules WHERE plan_id = ?').get(planId) ?? null;
}

/** Aktuelle (nicht ersetzte) Revision einer Gruppe — Zeile aus plans + Schedule. */
export function currentRevision(db, userId, revisionGroup) {
  const row = db
    .prepare(
      `SELECT p.id, p.name, p.schema_version, p.created_at, p.json_payload, p.active, ps.state, ps.revision_group,
              ps.start_date, ps.timezone, ps.weeks
       FROM plan_schedules ps JOIN plans p ON p.id = ps.plan_id
       WHERE ps.user_id = ? AND ps.revision_group = ? AND ps.state != 'superseded'
       ORDER BY p.id DESC LIMIT 1`
    )
    .get(userId, revisionGroup);
  if (!row) return null;
  return { ...row, plan: parsePlanRow(row) };
}

/** Vorgemerkter v2-Plan des Nutzers (höchstens einer), oder null. */
export function pendingPlan(db, userId) {
  const row = db
    .prepare(
      `SELECT p.id, p.name, p.json_payload, ps.start_date, ps.revision_group, ps.state
       FROM plan_schedules ps JOIN plans p ON p.id = ps.plan_id
       WHERE ps.user_id = ? AND ps.state = 'pending'
       ORDER BY p.id DESC LIMIT 1`
    )
    .get(userId);
  return row ? { ...row, plan: parsePlanRow(row) } : null;
}

/** Plan-JSON für den Export: nur der Vertrag, ohne plan_id und Laufzeitfelder. */
export function exportablePlan(plan) {
  if (!plan) return null;
  const { plan_id: _id, schedule: _s, ...rest } = plan;
  return rest;
}

export { planEndDate };

/**
 * Neue Revision eines v2-Plans in derselben Gruppe. Die alte Revision bleibt als
 * unveränderliche Zeile stehen (Sessions zeigen weiter auf sie).
 */
export function createRevision(db, userId, current, plan) {
  return db.transaction(() => {
    db.prepare("UPDATE plan_schedules SET state = 'superseded' WHERE plan_id = ?").run(current.id);
    db.prepare('UPDATE plans SET active = 0 WHERE id = ?').run(current.id);
    const id = Number(
      db
        .prepare('INSERT INTO plans (user_id, name, schema_version, json_payload, active) VALUES (?, ?, ?, ?, ?)')
        .run(userId, plan.name, plan.schema_version, JSON.stringify(plan), current.state === 'active' ? 1 : 0)
        .lastInsertRowid
    );
    db.prepare(
      `INSERT INTO plan_schedules (plan_id, user_id, start_date, timezone, weeks, state, revision_group)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, userId, plan.start_date, plan.timezone, plan.weeks, current.state, current.revision_group);
    return id;
  })();
}
