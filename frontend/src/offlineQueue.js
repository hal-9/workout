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

function keyFor(payload) {
  return `${payload.session_id}:${payload.exercise_id}:${payload.set_number}`;
}

const newRev = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// Alte Einträge (vor Account-Bindung) haben keine userId — die gehören
// niemand Bestimmtem und laufen weiter; der Server prüft den Besitz.
const ownedBy = (userId) => (e) => e.userId == null || e.userId === userId;

/** Offene (nicht abgelehnte) Einträge des angemeldeten Accounts. */
export async function getQueuedSets() {
  return (await idbStore.getAll()).filter((e) => ownedBy(currentUserId)(e) && !e.failed);
}

/** Vom Server abgelehnte Änderungen — sichtbar statt still gelöscht. */
export async function getFailedEntries() {
  return (await idbStore.getAll()).filter((e) => ownedBy(currentUserId)(e) && e.failed);
}

/** Offene und abgelehnte Einträge in einem Lesevorgang. */
export async function getQueueCounts() {
  const own = (await idbStore.getAll()).filter(ownedBy(currentUserId));
  const failed = own.filter((e) => e.failed).length;
  return { pending: own.length - failed, failed };
}

export async function discardFailedEntries() {
  for (const entry of await getFailedEntries()) await idbStore.remove(entry.key);
}

const defaultHandlers = {
  postSet: (sessionId, payload) => api.post(`/sessions/${sessionId}/sets`, payload),
  deleteSet: (sessionId, payload) => api.delete(`/sessions/${sessionId}/sets`, payload),
  postFinish: (sessionId, payload) => api.post(`/sessions/${sessionId}/finish`, payload),
  // v2-Ereignisse mit stabiler event_id: Intervall-Fortschritt (seq-geschützt) und RIR.
  postInterval: (sessionId, payload) => api.post(`/sessions/${sessionId}/interval`, payload),
  postRpe: (sessionId, payload) => api.post(`/sessions/${sessionId}/rpe`, payload),
};

const EVENT_HANDLERS = { interval: 'postInterval', rpe: 'postRpe' };

/**
 * Spielt die Warteschlange ab. Reihenfolge: alle Satz-Änderungen vor jedem
 * Abschluss, damit „fertig" nie vor den letzten Sätzen beim Server ankommt.
 * Ohne Netz (kein HTTP-Status), abgemeldet (401) oder 5xx: abbrechen, später erneut.
 * Abgelehnt (4xx): als fehlgeschlagen markieren und mit dem Rest weitermachen.
 * Ein 409 auf einen Abschluss heißt „schon beendet/verworfen" — erledigt.
 */
export async function replayWith(store, handlers, userId) {
  const entries = (await store.getAll())
    .filter((e) => ownedBy(userId)(e) && !e.failed)
    .sort((a, b) => (a.operation === 'finish') - (b.operation === 'finish'));
  for (const entry of entries) {
    try {
      if (entry.operation === 'finish') await handlers.postFinish(entry.sessionId, entry.payload);
      else if (EVENT_HANDLERS[entry.operation]) await handlers[EVENT_HANDLERS[entry.operation]](entry.sessionId, entry.payload);
      else if (entry.operation === 'delete') await handlers.deleteSet(entry.sessionId, entry.payload);
      else await handlers.postSet(entry.sessionId, entry.payload);
      await store.removeIfUnchanged(entry.key, entry.rev);
    } catch (err) {
      if (!err.status || err.status >= 500 || err.status === 401) break;
      if (entry.operation === 'finish' && err.status === 409) await store.removeIfUnchanged(entry.key, entry.rev);
      else await store.markFailed(entry.key, entry.rev, err.status);
    }
  }
}

// Ein Sync zur Zeit pro Tab: online-Event, Indikator und Abschluss können
// gleichzeitig anstoßen — sie reihen sich hintereinander.
let chain = Promise.resolve();
export function syncQueue(handlers = defaultHandlers, store = idbStore) {
  chain = chain.then(() => replayWith(store, handlers, currentUserId)).catch(() => {});
  return chain;
}

/**
 * Satz-Änderungen einer Session zum Server bringen. Eine Regel für Loggen,
 * Entfernen und nachträgliches Ändern: sofort senden; ohne Netz oder bei
 * Ablehnung in die Warteschlange — der Sync wiederholt Netzfehler und zeigt
 * Ablehnungen an, statt sie still zu verlieren.
 * `onSent({ sessionId, operation, payload })` läuft nach jedem erfolgreichen Senden. Tests geben Speicher und
 * Handler hinein.
 */
export function createSetSync({ store = idbStore, handlers = defaultHandlers, onSent = () => {}, delayMs = 600 } = {}) {
  const pending = new Map();
  const put = (key, sessionId, operation, payload) =>
    store.put({ key, rev: newRev(), userId: currentUserId, sessionId, operation, payload });

  async function send(sessionId, operation, payload) {
    const key = keyFor({ session_id: sessionId, ...payload });
    try {
      if (operation === 'delete') await handlers.deleteSet(sessionId, payload);
      else await handlers.postSet(sessionId, payload);
      // Ältere Offline-Version desselben Satzes darf das nicht überschreiben.
      await store.remove(key);
      onSent({ sessionId, operation, payload });
      return true;
    } catch {
      await put(key, sessionId, operation, payload);
      return false;
    }
  }

  // Alle entprellten Änderungen jetzt senden (Abschluss, Verlassen).
  function flush() {
    const runs = [...pending.values()];
    for (const { timer } of runs) clearTimeout(timer);
    return Promise.all(runs.map(({ run }) => run()));
  }

  return {
    /** Satz speichern. `true` = beim Server, `false` = in der Warteschlange. */
    save: (sessionId, payload) => send(sessionId, 'upsert', payload),
    remove: (sessionId, setKey) => send(sessionId, 'delete', setKey),
    /**
     * Entprellt speichern, pro `key` nur der letzte Stand. `getPayload` wird
     * erst beim Senden gefragt; `null` heißt: nichts mehr zu speichern.
     */
    saveLater(sessionId, key, getPayload) {
      clearTimeout(pending.get(key)?.timer);
      const run = async () => {
        pending.delete(key);
        const payload = getPayload();
        if (payload) await send(sessionId, 'upsert', payload);
      };
      pending.set(key, { timer: setTimeout(run, delayMs), run });
    },
    flush,
    /**
     * v2-Ereignis (`interval` | `rpe`) senden, sonst einreihen. Pro Session und
     * Übung zählt nur der letzte Stand; event_id/seq verhindern Doppelbuchung.
     */
    async event(sessionId, operation, payload) {
      const key = `${operation}:${sessionId}:${payload.exercise_id}`;
      try {
        await handlers[EVENT_HANDLERS[operation]](sessionId, payload);
        await store.remove(key);
        return true;
      } catch {
        await put(key, sessionId, operation, payload);
        return false;
      }
    },
    /**
     * Workout abschließen — immer nach allen Satz-Änderungen. Bleibt für die
     * Session etwas offen (offline), reiht sich der Abschluss dahinter ein:
     * `{ queued: true }`. Sonst `{ queued: false, result }`. Lehnt der Server
     * den Abschluss ab, fliegt der Fehler.
     */
    async finish(sessionId, payload) {
      await flush();
      await syncQueue(handlers, store);
      const open = (await store.getAll()).filter((e) => ownedBy(currentUserId)(e) && !e.failed);
      if (!open.some((e) => e.sessionId === sessionId)) {
        try {
          return { queued: false, result: await handlers.postFinish(sessionId, payload) };
        } catch (err) {
          if (err.status) throw err;
        }
      }
      await put(`finish:${sessionId}`, sessionId, 'finish', payload);
      return { queued: true };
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
