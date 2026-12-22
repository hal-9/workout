import { z } from 'zod';
import { dayNumber, isIsoDate, localDateOf, mondayOf, V2_TIMEZONE } from 'shared';
import { areFriends } from './friends.js';
import { nowMs, todayLocal } from './planSchedule.js';

// Kooperative Challenges (P5.2): ein gemeinsames Ziel, keine Rangliste. Nach
// außen gehen nur Namen, die Summe und der eigene Beitrag.

const WEEK_MIN_DAYS = 2; // Wochenkonstanz: jedes Mitglied trainiert an zwei Tagen

const isoDate = z.string().refine(isIsoDate, 'Kein gültiges Datum');
export const challengeSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    kind: z.enum(['workouts', 'weeks', 'shared_days']).default('workouts'),
    target: z.number().int().min(1).max(1000).default(40),
    from_date: isoDate,
    to_date: isoDate,
    invite: z.array(z.number().int().positive()).max(20).default([]),
  })
  .strict()
  .refine((c) => c.from_date <= c.to_date && dayNumber(c.to_date) - dayNumber(c.from_date) < 366, {
    path: ['to_date'],
    message: 'Zeitraum ungültig (höchstens ein Jahr)',
  });

/** Aktive Mitglieder, deren Freundschaft mit dem Ersteller noch besteht. */
function activeMembers(db, challenge) {
  return db
    .prepare(
      `SELECT m.user_id, m.joined_at, u.name FROM challenge_members m JOIN users u ON u.id = m.user_id
       WHERE m.challenge_id = ? AND m.status = 'active' ORDER BY m.joined_at, m.user_id`
    )
    .all(challenge.id)
    .filter((m) => m.user_id === challenge.creator_id || areFriends(db, challenge.creator_id, m.user_id));
}

/**
 * Beiträge aus den beendeten Sessions ableiten: ab Beitritt, im Zeitraum der
 * Gruppenzone, bis zum Ende der Challenge. Idempotent — Wiederholung,
 * Offline-Replay und nachträgliches Verwerfen können nichts doppelt zählen.
 */
function syncContributions(db, challenge, members) {
  const rows = members.flatMap((m) =>
    db
      .prepare(
        `SELECT id, finished_at FROM sessions WHERE user_id = ? AND status = 'finished' AND finished_at >= ? AND (? IS NULL OR finished_at <= ?)`
      )
      .all(m.user_id, m.joined_at, challenge.ended_at, challenge.ended_at)
      .map((s) => ({ session_id: s.id, user_id: m.user_id, local_date: localDateOf(new Date(`${s.finished_at.replace(' ', 'T')}Z`), challenge.timezone) }))
      .filter((s) => s.local_date >= challenge.from_date && s.local_date <= challenge.to_date)
  );
  db.transaction(() => {
    const valid = new Set(rows.map((r) => r.session_id));
    for (const { session_id } of db.prepare('SELECT session_id FROM challenge_contributions WHERE challenge_id = ?').all(challenge.id)) {
      if (!valid.has(session_id)) db.prepare('DELETE FROM challenge_contributions WHERE challenge_id = ? AND session_id = ?').run(challenge.id, session_id);
    }
    const insert = db.prepare('INSERT OR IGNORE INTO challenge_contributions (challenge_id, session_id, user_id, local_date) VALUES (?, ?, ?, ?)');
    for (const r of rows) insert.run(challenge.id, r.session_id, r.user_id, r.local_date);
  })();
  return rows;
}

function progressOf(kind, rows, members) {
  if (kind === 'workouts') return rows.length;
  const everyone = (group, min) =>
    members.length > 1 && members.every((m) => new Set(group.filter((r) => r.user_id === m.user_id).map((r) => r.local_date)).size >= min);
  if (kind === 'shared_days') return [...Map.groupBy(rows, (r) => r.local_date).values()].filter((g) => everyone(g, 1)).length;
  return [...Map.groupBy(rows, (r) => mondayOf(r.local_date)).values()].filter((g) => everyone(g, WEEK_MIN_DAYS)).length;
}

/** Zeile und eigene Mitgliedschaft — oder null, wenn Zugriff fehlt (nach außen immer 404). */
function access(db, userId, id) {
  const challenge = db.prepare('SELECT * FROM challenges WHERE id = ?').get(id);
  const membership = challenge && db.prepare('SELECT * FROM challenge_members WHERE challenge_id = ? AND user_id = ?').get(id, userId);
  if (!membership) return null;
  if (challenge.creator_id !== userId && !areFriends(db, challenge.creator_id, userId)) return null;
  return { challenge, membership };
}

function view(db, userId, { challenge, membership }) {
  const creator = db.prepare('SELECT name FROM users WHERE id = ?').get(challenge.creator_id).name;
  const base = {
    id: challenge.id,
    title: challenge.title,
    kind: challenge.kind,
    target: challenge.target,
    from_date: challenge.from_date,
    to_date: challenge.to_date,
    creator,
    is_creator: challenge.creator_id === userId,
    membership: membership.status,
    status: challenge.ended_at || todayLocal(challenge.timezone) > challenge.to_date ? 'ended' : todayLocal(challenge.timezone) < challenge.from_date ? 'upcoming' : 'running',
  };
  // Eingeladene sehen, worum es geht — noch keine Mitglieder und keinen Stand.
  if (membership.status !== 'active') return base;
  const members = activeMembers(db, challenge);
  const rows = syncContributions(db, challenge, members);
  return {
    ...base,
    members: members.map((m) => m.name),
    progress: progressOf(challenge.kind, rows, members),
    own: rows.filter((r) => r.user_id === userId).length,
  };
}

export function listChallenges(db, userId) {
  return db
    .prepare('SELECT challenge_id FROM challenge_members WHERE user_id = ? ORDER BY challenge_id DESC')
    .all(userId)
    .map((r) => access(db, userId, r.challenge_id))
    .filter(Boolean)
    .map((a) => view(db, userId, a));
}

export function challengeFor(db, userId, id) {
  const a = access(db, userId, id);
  return a ? view(db, userId, a) : null;
}

const sqlNow = () => new Date(nowMs()).toISOString().slice(0, 19).replace('T', ' ');

export function createChallenge(db, userId, input) {
  const strangers = input.invite.filter((id) => id === userId || !areFriends(db, userId, id));
  if (strangers.length) return { status: 403, body: { error: 'only friends can be invited' } };
  const id = db.transaction(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO challenges (creator_id, title, kind, target, from_date, to_date, timezone) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, input.title, input.kind, input.target, input.from_date, input.to_date, V2_TIMEZONE);
    const add = db.prepare('INSERT OR IGNORE INTO challenge_members (challenge_id, user_id, status, joined_at) VALUES (?, ?, ?, ?)');
    add.run(lastInsertRowid, userId, 'active', sqlNow());
    for (const friend of input.invite) add.run(lastInsertRowid, friend, 'invited', null);
    return Number(lastInsertRowid);
  })();
  return { status: 201, body: challengeFor(db, userId, id) };
}

export function inviteTo(db, userId, id, friendId) {
  const a = access(db, userId, id);
  if (!a || a.challenge.creator_id !== userId) return { status: 404, body: { error: 'not found' } };
  if (a.challenge.ended_at) return { status: 409, body: { error: 'challenge ended' } };
  if (friendId === userId || !areFriends(db, userId, friendId)) return { status: 403, body: { error: 'only friends can be invited' } };
  db.prepare("INSERT OR IGNORE INTO challenge_members (challenge_id, user_id, status) VALUES (?, ?, 'invited')").run(id, friendId);
  return { status: 200, body: challengeFor(db, userId, id) };
}

export function acceptChallenge(db, userId, id) {
  const a = access(db, userId, id);
  if (!a) return { status: 404, body: { error: 'not found' } };
  if (a.challenge.ended_at) return { status: 409, body: { error: 'challenge ended' } };
  db.prepare("UPDATE challenge_members SET status = 'active', joined_at = ? WHERE challenge_id = ? AND user_id = ? AND status = 'invited'").run(sqlNow(), id, userId);
  return { status: 200, body: challengeFor(db, userId, id) };
}

function removeMember(db, id, userId) {
  db.prepare('DELETE FROM challenge_contributions WHERE challenge_id = ? AND user_id = ?').run(id, userId);
  db.prepare('DELETE FROM challenge_members WHERE challenge_id = ? AND user_id = ?').run(id, userId);
}

/** Ablehnen oder verlassen: Mitgliedschaft und Beiträge weg. Der Ersteller beendet stattdessen. */
export function leaveChallenge(db, userId, id) {
  const a = access(db, userId, id);
  if (!a) return { status: 404, body: { error: 'not found' } };
  if (a.challenge.creator_id === userId) return { status: 409, body: { error: 'creator must end the challenge' } };
  db.transaction(() => removeMember(db, id, userId))();
  return { status: 200, body: { ok: true } };
}

export function endChallenge(db, userId, id) {
  const a = access(db, userId, id);
  if (!a || a.challenge.creator_id !== userId) return { status: 404, body: { error: 'not found' } };
  db.prepare('UPDATE challenges SET ended_at = COALESCE(ended_at, ?) WHERE id = ?').run(sqlNow(), id);
  return { status: 200, body: challengeFor(db, userId, id) };
}

/** Entfreundet: gegenseitige Mitgliedschaften in den Challenges der beiden auflösen. */
export function dropSharedChallenges(db, userA, userB) {
  const rows = db
    .prepare(
      `SELECT m.challenge_id, m.user_id FROM challenge_members m JOIN challenges c ON c.id = m.challenge_id
       WHERE (c.creator_id = ? AND m.user_id = ?) OR (c.creator_id = ? AND m.user_id = ?)`
    )
    .all(userA, userB, userB, userA);
  for (const r of rows) removeMember(db, r.challenge_id, r.user_id);
}
