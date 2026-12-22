import { api } from './api.js';

const DB_NAME = 'workout-offline-queue';
const STORE_NAME = 'set-upserts';

// Einträge gehören einem Account: nach Konto-Wechsel auf demselben Gerät
// werden fremde Einträge weder gezählt noch abgespielt (bleiben aber liegen,
// bis der Account zurückkommt). Gesetzt in App, sobald /me bekannt ist.
let currentUserId = null;
export function setQueueUser(id) {
  currentUserId = id ?? null;
}

// Eine Verbindung für alle Zugriffe; bei Fehler/Schließen wird neu geöffnet.
let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const reset = () => {
        dbPromise = null;
        db.close();
      };
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = reset;
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    let result;
    Promise.resolve(fn(tx.objectStore(STORE_NAME))).then((r) => {
      result = r;
    });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
  });
}

const request = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

// IndexedDB-Speicher hinter derselben kleinen Schnittstelle, die die
// Replay-Logik nutzt — Tests geben einen Speicher im Arbeitsspeicher hinein.
const idbStore = {
  getAll: () => withStore('readonly', (s) => request(s.getAll())),
  get: (key) => withStore('readonly', (s) => request(s.get(key))),
  put: (entry) => withStore('readwrite', (s) => request(s.put(entry))),
  remove: (key) => withStore('readwrite', (s) => request(s.delete(key))),
  // Nur löschen, wenn der Eintrag noch der gesendete ist. Wurde er während des
  // Requests neu geschrieben (neue rev), bleibt die neuere Änderung erhalten.
  removeIfUnchanged: (key, rev) =>
    withStore('readwrite', async (s) => {
      const current = await request(s.get(key));
      if (current?.rev === rev) await request(s.delete(key));
    }),
  markFailed: (key, rev, status) =>
    withStore('readwrite', async (s) => {
      const current = await request(s.get(key));
      if (current?.rev === rev) await request(s.put({ ...current, failed: status }));
    }),
};

// Alle Schlüssel tragen Account, Session, Typ und Satz/Übung. Speichern und
// Löschen desselben Satzes teilen sich den Schlüssel: nur der letzte Stand zählt.
function keyFor(userId, sessionId, operation, payload) {
  const base = `u${userId}:s${sessionId}`;
  if (operation === 'finish') return `${base}:finish`;
  if (operation === 'note') return `${base}:note:${payload.exercise_id}:${payload.location}`;
  if (EVENT_HANDLERS[operation]) return `${base}:${operation}:${payload.exercise_id}`;
  return `${base}:set:${payload.exercise_id}:${payload.set_number}`;
}

const newRev = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// `note` gehört zu keinem Workout (sessionId 'notes'), nutzt aber dieselbe Zustellung.
const EVENT_HANDLERS = { interval: 'postInterval', rpe: 'postRpe', note: 'putNote' };

const ownedBy = (userId) => (e) => e.userId != null && e.userId === userId;
// Einträge ohne Account-Bindung: Besitzer unbekannt, nie automatisch senden.
const isLegacy = (e) => e.userId == null;
const isSetWrite = (e) => e.operation !== 'finish';

// Der Server hat die Änderung geprüft und abgelehnt. Netzfehler, 401, 429 und
// 5xx sagen nichts über die Änderung selbst — die bleiben offen.
const isRejection = (err) => Boolean(err?.status) && err.status !== 401 && err.status !== 429 && err.status < 500;

// Gegenseitiger Ausschluss über Tabs (Web Locks); ohne die API pro Tab.
const localLocks = new Map();
function withLock(name, fn) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request(name, fn);
  const run = (localLocks.get(name) ?? Promise.resolve()).then(fn);
  localLocks.set(name, run.catch(() => {}));
  return run;
}
const withSessionLock = (userId, sessionId, fn) => withLock(`lilief-session:${userId}:${sessionId}`, fn);

/** Offene (nicht abgelehnte) Einträge des angemeldeten Accounts. */
export async function getQueuedSets() {
  return (await idbStore.getAll()).filter((e) => ownedBy(currentUserId)(e) && !e.failed);
}

const needsDecision = (e) => (ownedBy(currentUserId)(e) && e.failed) || isLegacy(e);

/** Abgelehnte oder nicht zuordenbare Änderungen — sichtbar statt still gelöscht. */
export async function getFailedEntries() {
  return (await idbStore.getAll()).filter(needsDecision);
}

/** Offene und abgelehnte Einträge in einem Lesevorgang. */
export async function getQueueCounts() {
  const all = await idbStore.getAll();
  return {
    pending: all.filter((e) => ownedBy(currentUserId)(e) && !e.failed).length,
    failed: all.filter(needsDecision).length,
  };
}

export async function discardFailedEntries() {
  for (const entry of await getFailedEntries()) await idbStore.removeIfUnchanged(entry.key, entry.rev);
}

/** Abgelehnte Änderungen noch einmal versuchen. Nicht zuordenbare bleiben isoliert. */
export async function retryFailedEntries() {
  for (const { failed, ...entry } of await getFailedEntries()) {
    if (failed && !isLegacy(entry)) await idbStore.put({ ...entry, rev: newRev() });
  }
}

const defaultHandlers = {
  postSet: (sessionId, payload) => api.post(`/sessions/${sessionId}/sets`, payload),
  deleteSet: (sessionId, payload) => api.delete(`/sessions/${sessionId}/sets`, payload),
  postFinish: (sessionId, payload) => api.post(`/sessions/${sessionId}/finish`, payload),
  // v2-Ereignisse mit stabiler event_id: Intervall-Fortschritt (seq-geschützt) und RIR.
  postInterval: (sessionId, payload) => api.post(`/sessions/${sessionId}/interval`, payload),
  postRpe: (sessionId, payload) => api.post(`/sessions/${sessionId}/rpe`, payload),
  putNote: (_sessionId, { exercise_id, location, note, revision_group }) => {
    const path = `/exercise-notes/${encodeURIComponent(exercise_id)}`;
    if (note) return api.put(path, { location, note, revision_group });
    return api.delete(`${path}?location=${location}${revision_group ? `&revision_group=${revision_group}` : ''}`);
  },
};

function deliver(handlers, { operation, sessionId, payload }) {
  if (operation === 'finish') return handlers.postFinish(sessionId, payload);
  if (EVENT_HANDLERS[operation]) return handlers[EVENT_HANDLERS[operation]](sessionId, payload);
  if (operation === 'delete') return handlers.deleteSet(sessionId, payload);
  return handlers.postSet(sessionId, payload);
}

// Einträge älterer App-Versionen: mit Account auf den neuen Schlüssel heben
// (ein neuerer Eintrag dort gewinnt), ohne Account isolieren.
async function migrateLegacy(store, entries) {
  for (const entry of entries) {
    if (isLegacy(entry)) {
      if (!entry.failed) await store.markFailed(entry.key, entry.rev, 'legacy');
      continue;
    }
    const key = keyFor(entry.userId, entry.sessionId, entry.operation, entry.payload);
    if (entry.key === key) continue;
    if (!(await store.get(key))) await store.put({ ...entry, key });
    await store.removeIfUnchanged(entry.key, entry.rev);
  }
}

// Eine Session abspielen: erst Sätze und Ereignisse, dann der Abschluss — und
// der nur, wenn davor nichts offen oder abgelehnt ist.
async function replaySession(store, handlers, userId, sessionId, finished) {
  const mine = async () => (await store.getAll()).filter((e) => ownedBy(userId)(e) && e.sessionId === sessionId);
  const keys = (await mine()).sort((a, b) => isSetWrite(b) - isSetWrite(a)).map((e) => e.key);
  for (const key of keys) {
    const entry = await store.get(key);
    if (!entry || entry.failed) continue;
    if (entry.operation === 'finish' && (await mine()).some(isSetWrite)) return null;
    try {
      const result = await deliver(handlers, entry);
      await store.removeIfUnchanged(key, entry.rev);
      if (entry.operation === 'finish') finished.push({ sessionId, result });
    } catch (err) {
      if (!isRejection(err)) return !err.status ? 'offline' : err.status === 401 ? 'paused' : 'retry';
      // Bereits beendet beantwortet der Server mit 200 (already_finished). Ein
      // 409 auf den Abschluss heißt also: anderswo verworfen — ein Konflikt.
      const reason = entry.operation === 'finish' && err.status === 409 ? 'discarded' : err.status;
      await store.markFailed(key, entry.rev, reason);
    }
  }
  return null;
}

/**
 * Spielt die Warteschlange ab, Session für Session unter derselben Sperre wie
 * direkte Writes. Ohne Netz, abgemeldet (401), 429 oder 5xx: abbrechen, die
 * Einträge bleiben. Abgelehnt (4xx): markieren und weitermachen.
 * `retry` = Server überlastet, später erneut; `finished` = jetzt beendete Sessions.
 */
export async function replayWith(store, handlers, userId, { sessionId } = {}) {
  await migrateLegacy(store, await store.getAll());
  const sessionIds = new Set(
    (await store.getAll())
      .filter((e) => ownedBy(userId)(e) && !e.failed && (sessionId == null || e.sessionId === sessionId))
      .map((e) => e.sessionId)
  );
  const finished = [];
  for (const id of sessionIds) {
    const stop = await withSessionLock(userId, id, () => replaySession(store, handlers, userId, id, finished));
    if (stop) return { retry: stop === 'retry', stopped: stop, finished };
  }
  return { retry: false, stopped: null, finished };
}

/** Feuert, wenn etwas offen bleibt oder abgelehnt wurde — für die Statusanzeige. */
export const QUEUE_CHANGED_EVENT = 'lilief-queue-changed';
const announce = (type, detail) => globalThis.window?.dispatchEvent(new CustomEvent(type, { detail }));

/** Feuert, wenn die Warteschlange offline beendete Workouts abgeschlossen hat. */
export const QUEUE_FINISHED_EVENT = 'lilief-queue-finished';

const MAX_RETRIES = 5;
let retryAttempt = 0;
let retryTimer = null;

// Begrenzter Backoff (2 s … 32 s); online-Event und App-Start beginnen neu.
function scheduleRetry(handlers, store) {
  if (retryTimer || retryAttempt >= MAX_RETRIES) return;
  retryTimer = setTimeout(() => runSync(handlers, store), 2000 * 2 ** retryAttempt++);
}

// Ein Sync zur Zeit, über alle Tabs: online-Event, Indikator und Backoff
// können gleichzeitig anstoßen — sie reihen sich hintereinander.
async function runSync(handlers, store) {
  clearTimeout(retryTimer);
  retryTimer = null;
  try {
    const outcome = await withLock('lilief-queue-replay', () => replayWith(store, handlers, currentUserId));
    if (outcome.finished.length) {
      announce(QUEUE_FINISHED_EVENT, outcome.finished);
    }
    announce(QUEUE_CHANGED_EVENT);
    if (outcome.stopped === 'retry' || outcome.stopped === 'offline') scheduleRetry(handlers, store);
    else retryAttempt = 0;
    return outcome;
  } catch {
    return null;
  }
}

export function syncQueue(handlers = defaultHandlers, store = idbStore) {
  retryAttempt = 0;
  return runSync(handlers, store);
}

/**
 * Satz-Änderungen einer Session zum Server bringen. Eine Regel für alles: der
 * Stand liegt zuerst dauerhaft in der Warteschlange, dann geht er unter der
 * Session-Sperre raus und verschwindet nur, wenn ihn nichts Neueres ersetzt hat.
 * `onSent({ sessionId, operation, payload })` läuft nach jedem erfolgreichen
 * Senden. Tests geben Speicher und Handler hinein.
 */
export function createSetSync({ store = idbStore, handlers = defaultHandlers, onSent = () => {}, delayMs = 600 } = {}) {
  const pending = new Map();
  const inflight = new Set();

  async function persist(userId, sessionId, operation, payload) {
    const entry = {
      key: keyFor(userId, sessionId, operation, payload),
      rev: newRev(),
      userId,
      sessionId,
      operation,
      payload,
    };
    await store.put(entry);
    return entry;
  }

  /** `true` = beim Server (oder von einem neueren Stand abgelöst), `false` = in der Warteschlange. */
  function write(sessionId, operation, payload, userId = currentUserId) {
    const run = (async () => {
      let entry;
      try {
        entry = await persist(userId, sessionId, operation, payload);
      } catch {
        // Kein lokaler Speicher (privater Modus, voll): wenigstens direkt senden.
        entry = { key: null, rev: null, userId, sessionId, operation, payload };
      }
      return withSessionLock(userId, sessionId, async () => {
        if (entry.key && (await store.get(entry.key))?.rev !== entry.rev) return true;
        try {
          await deliver(handlers, entry);
        } catch (err) {
          if (!entry.key) throw err;
          if (isRejection(err)) await store.markFailed(entry.key, entry.rev, err.status);
          else if (err.status !== 401) scheduleRetry(handlers, store);
          announce(QUEUE_CHANGED_EVENT);
          return false;
        }
        if (entry.key) await store.removeIfUnchanged(entry.key, entry.rev);
        onSent({ sessionId, operation, payload });
        return true;
      });
    })();
    inflight.add(run);
    const done = () => inflight.delete(run);
    run.then(done, done);
    return run;
  }

  // Alle entprellten Änderungen jetzt senden (Abschluss, Verlassen).
  function flush() {
    const runs = [...pending.values()];
    for (const { timer } of runs) clearTimeout(timer);
    return Promise.all(runs.map(({ run }) => run()));
  }

  return {
    /** Satz speichern. `true` = beim Server, `false` = in der Warteschlange. */
    save: (sessionId, payload) => write(sessionId, 'upsert', payload),
    remove: (sessionId, setKey) => write(sessionId, 'delete', setKey),
    /**
     * Entprellt senden, pro `key` nur der letzte Stand. `getPayload` wird erst
     * beim Senden gefragt; `null` heißt: nichts mehr zu speichern.
     */
    saveLater(sessionId, key, getPayload) {
      clearTimeout(pending.get(key)?.timer);
      const userId = currentUserId;
      const run = async () => {
        pending.delete(key);
        const payload = getPayload();
        if (payload) await write(sessionId, 'upsert', payload, userId);
      };
      pending.set(key, { timer: setTimeout(() => run().catch(() => {}), delayMs), run });
    },
    flush,
    /** v2-Ereignis (`interval` | `rpe`): pro Session und Übung zählt nur der letzte Stand. */
    event: (sessionId, operation, payload) => write(sessionId, operation, payload),
    /**
     * Workout abschließen — immer nach allen Änderungen dieser Session. Bleibt
     * etwas offen (offline), reiht sich der Abschluss dahinter ein:
     * `{ queued: true }`. Sonst `{ queued: false, result }`. Ist eine Änderung
     * abgelehnt, fliegt `code: 'blocked'`; lehnt der Server den Abschluss ab,
     * fliegt dessen Fehler.
     */
    async finish(sessionId, payload) {
      const userId = currentUserId;
      await flush();
      await Promise.allSettled([...inflight]);
      await replayWith(store, handlers, userId, { sessionId });
      return withSessionLock(userId, sessionId, async () => {
        const open = (await store.getAll()).filter(
          (e) => ownedBy(userId)(e) && e.sessionId === sessionId && isSetWrite(e)
        );
        const rejected = open.filter((e) => e.failed);
        if (rejected.length) {
          throw Object.assign(new Error('finish blocked by rejected changes'), { code: 'blocked', entries: rejected });
        }
        if (!open.length) {
          try {
            const result = await handlers.postFinish(sessionId, payload);
            await store.remove(keyFor(userId, sessionId, 'finish'));
            return { queued: false, result };
          } catch (err) {
            if (isRejection(err)) throw err;
          }
        }
        await persist(userId, sessionId, 'finish', payload);
        scheduleRetry(handlers, store);
        announce(QUEUE_CHANGED_EVENT);
        return { queued: true };
      });
    },
  };
}

/**
 * Offline geloggte Sätze in den zuletzt bekannten Server-Stand einer Session
 * einrechnen (Kaltstart ohne Netz): Upserts ersetzen/ergänzen, Löschungen
 * entfernen. Abgelehnte Einträge zählen nicht.
 */
export function mergeQueuedSets(setLogs = [], entries = [], sessionId) {
  const byKey = new Map(setLogs.map((log) => [`${log.exercise_id}:${log.set_number}`, log]));
  for (const entry of entries) {
    if (entry.sessionId !== sessionId || entry.failed) continue;
    if (entry.operation !== 'upsert' && entry.operation !== 'delete') continue;
    const key = `${entry.payload.exercise_id}:${entry.payload.set_number}`;
    if (entry.operation === 'delete') byKey.delete(key);
    else byKey.set(key, { ...byKey.get(key), ...entry.payload });
  }
  return [...byKey.values()];
}
