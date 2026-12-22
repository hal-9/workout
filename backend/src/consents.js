import { z } from 'zod';

// session_ai ist der bisherige Stand (Auswertung nach dem Workout) und an, bis
// jemand widerspricht. Alles Neue ist aus, bis jemand zustimmt.
export const CONSENTS = {
  session_ai: { default: true },
  weekly_ai: { default: false },
  health_context: { default: false },
  session_notes: { default: false },
};
const OPT_OUT = (scope) => `no:${scope}`;

export function consents(db, userId) {
  const rows = new Set(db.prepare('SELECT scope FROM coach_consents WHERE user_id = ?').all(userId).map((r) => r.scope));
  return Object.fromEntries(
    Object.entries(CONSENTS).map(([scope, { default: on }]) => [scope, on ? !rows.has(OPT_OUT(scope)) : rows.has(scope)])
  );
}

export const consentSchema = z.object(Object.fromEntries(Object.keys(CONSENTS).map((k) => [k, z.boolean().optional()]))).strict();

export function saveConsents(db, userId, changes) {
  db.transaction(() => {
    for (const [scope, granted] of Object.entries(changes)) {
      const key = CONSENTS[scope].default ? OPT_OUT(scope) : scope;
      const store = CONSENTS[scope].default ? !granted : granted;
      if (store) db.prepare('INSERT OR IGNORE INTO coach_consents (user_id, scope) VALUES (?, ?)').run(userId, key);
      else db.prepare('DELETE FROM coach_consents WHERE user_id = ? AND scope = ?').run(userId, key);
      // Widerruf räumt auch den Text ab, der auf der Zustimmung beruht.
      if (!granted) db.prepare('DELETE FROM coach_texts WHERE user_id = ?').run(userId);
    }
  })();
  return consents(db, userId);
}
