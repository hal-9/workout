import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createSetSync, mergeQueuedSets, replayWith, setQueueUser } from './offlineQueue.js';

// Fake-Timer: der Backoff nach Netzfehlern soll in Tests nicht nachlaufen.
beforeEach(() => {
  vi.useFakeTimers();
  setQueueUser(1);
});
afterEach(() => {
  vi.useRealTimers();
  setQueueUser(null);
});

// Speicher im Arbeitsspeicher mit derselben Schnittstelle wie IndexedDB.
function memoryStore(entries) {
  const map = new Map(entries.map((e) => [e.key, { ...e }]));
  return {
    map,
    get: async (key) => map.get(key),
    getAll: async () => [...map.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
    put: async (entry) => {
      map.set(entry.key, entry);
    },
    remove: async (key) => {
      map.delete(key);
    },
    removeIfUnchanged: async (key, rev) => {
      if (map.get(key)?.rev === rev) map.delete(key);
    },
    markFailed: async (key, rev, status) => {
      if (map.get(key)?.rev === rev) map.set(key, { ...map.get(key), failed: status });
    },
  };
}

const set = (key, reps, extra = {}) => ({
  key,
  rev: `r-${key}-${reps}`,
  userId: 1,
  sessionId: 7,
  operation: 'upsert',
  payload: { exercise_id: 'row', set_number: Number(key.split(':').at(-1)), reps },
  ...extra,
});
const httpError = (status) => Object.assign(new Error('x'), { status });

describe('replayWith', () => {
  it('Abschluss kommt nach allen Sätzen, auch wenn der Schlüssel früher sortiert', async () => {
    const calls = [];
    const store = memoryStore([
      { key: '!finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} },
      set('u1:s7:set:row:1', 10),
    ]);
    await replayWith(
      store,
      {
        postSet: async () => calls.push('set'),
        postFinish: async () => calls.push('finish'),
      },
      1
    );
    expect(calls).toEqual(['set', 'finish']);
    expect(store.map.size).toBe(0);
  });

  it('neuere Änderung während des Requests bleibt erhalten (8 gesendet, 10 eingetippt)', async () => {
    const store = memoryStore([set('u1:s7:set:row:1', 8)]);
    const sent = [];
    const handlers = {
      postSet: async (_sid, payload) => {
        sent.push(payload.reps);
        if (payload.reps === 8) store.map.set('u1:s7:set:row:1', set('u1:s7:set:row:1', 10));
      },
    };
    await replayWith(store, handlers, 1);
    expect(store.map.get('u1:s7:set:row:1').payload.reps).toBe(10);
    await replayWith(store, handlers, 1);
    expect(sent).toEqual([8, 10]);
    expect(store.map.size).toBe(0);
  });

  it('abgelehnter Satz (409) bleibt als fehlgeschlagen sichtbar und blockiert den Rest nicht', async () => {
    const store = memoryStore([set('u1:s7:set:row:1', 8), set('u1:s7:set:row:2', 9)]);
    const ok = [];
    await replayWith(
      store,
      {
        postSet: async (_sid, p) => {
          if (p.set_number === 1) throw httpError(409);
          ok.push(p.set_number);
        },
      },
      1
    );
    expect(store.map.get('u1:s7:set:row:1').failed).toBe(409);
    expect(ok).toEqual([2]);
    expect(store.map.has('u1:s7:set:row:2')).toBe(false);
  });

  it('ohne Netz: abbrechen, nichts löschen, nichts als fehlgeschlagen markieren', async () => {
    const store = memoryStore([set('u1:s7:set:row:1', 8), set('u1:s7:set:row:2', 9)]);
    await replayWith(store, { postSet: async () => { throw new Error('offline'); } }, 1);
    expect([...store.map.values()].every((e) => !e.failed)).toBe(true);
    expect(store.map.size).toBe(2);
  });

  it('spielt keine Einträge eines anderen Accounts ab', async () => {
    const store = memoryStore([set('u1:s7:set:row:1', 8, { userId: 2 })]);
    const sent = [];
    await replayWith(store, { postSet: async (_s, p) => sent.push(p) }, 1);
    expect(sent).toEqual([]);
    expect(store.map.size).toBe(1);
  });

  it('Abschluss: „schon beendet“ (200) ist erledigt, 409 heißt verworfen und bleibt sichtbar', async () => {
    const store = memoryStore([{ key: 'u1:s7:finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} }]);
    await replayWith(store, { postFinish: async () => { throw httpError(409); } }, 1);
    expect(store.map.get('u1:s7:finish').failed).toBe('discarded');

    const done = memoryStore([{ key: 'u1:s7:finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} }]);
    const outcome = await replayWith(done, { postFinish: async () => ({ already_finished: true }) }, 1);
    expect(done.map.size).toBe(0);
    expect(outcome.finished.map((f) => f.sessionId)).toEqual([7]);
  });

  it('abgemeldet (401): später erneut, nicht als abgelehnt markieren', async () => {
    const store = memoryStore([set('u1:s7:set:row:1', 8)]);
    await replayWith(store, { postSet: async () => { throw httpError(401); } }, 1);
    expect(store.map.get('u1:s7:set:row:1').failed).toBeUndefined();
  });
});

describe('mergeQueuedSets', () => {
  const log = (set_number, reps) => ({ exercise_id: 'row', set_number, reps, weight_kg: 10 });
  const entry = (operation, set_number, reps, extra = {}) => ({
    sessionId: 7,
    operation,
    payload: { exercise_id: 'row', set_number, ...(reps != null && { reps, weight_kg: 10 }) },
    ...extra,
  });

  it('offline geloggte Sätze kommen beim Kaltstart dazu, Änderungen ersetzen, Löschungen entfernen', () => {
    const merged = mergeQueuedSets(
      [log(1, 10), log(2, 9)],
      [entry('upsert', 2, 11), entry('upsert', 3, 8), entry('delete', 1)],
      7
    );
    expect(merged.map((l) => [l.set_number, l.reps])).toEqual([[2, 11], [3, 8]]);
  });

  it('ignoriert andere Sessions, abgelehnte Einträge und den Abschluss', () => {
    const merged = mergeQueuedSets(
      [log(1, 10)],
      [entry('upsert', 2, 8, { sessionId: 8 }), entry('upsert', 3, 8, { failed: 409 }), { sessionId: 7, operation: 'finish', payload: {} }],
      7
    );
    expect(merged).toEqual([log(1, 10)]);
  });
});

describe('createSetSync', () => {
  const offline = () => Promise.reject(new Error('Failed to fetch'));
  const payload = (reps, n = 1) => ({ exercise_id: 'row', set_number: n, reps });

  function setup(handlers, entries = []) {
    const store = memoryStore(entries);
    const sent = [];
    const sync = createSetSync({
      store,
      handlers: {
        postSet: async (sid, p) => sent.push(['set', p.reps]),
        deleteSet: async () => sent.push(['delete']),
        postFinish: async () => (sent.push(['finish']), { session_id: 7 }),
        ...handlers,
      },
      onSent: () => sent.push(['onSent']),
      delayMs: 60_000,
    });
    return { store, sent, sync };
  }

  it('online: Satz geht direkt zum Server, eine ältere Offline-Version fliegt raus', async () => {
    const { store, sent, sync } = setup({}, [set('u1:s7:set:row:1', 8)]);
    expect(await sync.save(7, payload(10))).toBe(true);
    expect(sent).toEqual([['set', 10], ['onSent']]);
    expect(store.map.size).toBe(0);
  });

  it('offline: Loggen und Entfernen landen in der Warteschlange', async () => {
    const { store, sync } = setup({ postSet: offline, deleteSet: offline });
    expect(await sync.save(7, payload(10, 1))).toBe(false);
    expect(await sync.remove(7, { exercise_id: 'row', set_number: 2 })).toBe(false);
    expect([...store.map.values()].map((e) => [e.key, e.operation])).toEqual([
      ['u1:s7:set:row:1', 'upsert'],
      ['u1:s7:set:row:2', 'delete'],
    ]);
  });

  it('abgelehnt: bleibt in der Warteschlange und wird beim Sync sichtbar statt verloren', async () => {
    const reject = () => Promise.reject(httpError(422));
    const { store, sync } = setup({ postSet: reject });
    expect(await sync.save(7, payload(10))).toBe(false);
    await replayWith(store, { postSet: reject }, 1);
    expect(store.map.get('u1:s7:set:row:1').failed).toBe(422);
  });

  it('entprellt: pro Satz nur der letzte Stand, erst beim Senden gelesen', async () => {
    const { sent, sync } = setup();
    let reps = 8;
    sync.saveLater(7, 'row:0', () => payload(reps));
    reps = 11;
    sync.saveLater(7, 'row:0', () => payload(reps));
    sync.saveLater(7, 'row:1', () => null); // Satz inzwischen nicht mehr erledigt
    await sync.flush();
    expect(sent).toEqual([['set', 11], ['onSent']]);
    await sync.flush();
    expect(sent).toHaveLength(2);
  });

  it('Abschluss wartet auf ausstehende Änderungen und liefert die Antwort', async () => {
    const { sent, sync } = setup();
    sync.saveLater(7, 'row:0', () => payload(9));
    const outcome = await sync.finish(7, { note: null });
    expect(sent.map(([kind]) => kind)).toEqual(['set', 'onSent', 'finish']);
    expect(outcome).toEqual({ queued: false, result: { session_id: 7 } });
  });

  it('Abschluss offline oder hinter offenen Sätzen reiht sich in die Warteschlange', async () => {
    const { store, sync } = setup({ postSet: offline, postFinish: offline });
    await sync.save(7, payload(10));
    expect(await sync.finish(7, { note: 'x' })).toEqual({ queued: true });
    expect(store.map.get('u1:s7:finish')).toMatchObject({ operation: 'finish', payload: { note: 'x' } });

    const alone = setup({ postFinish: offline });
    expect(await alone.sync.finish(7, {})).toEqual({ queued: true });
  });

  it('vom Server abgelehnter Abschluss wird gemeldet, nicht eingereiht', async () => {
    const { store, sync } = setup({ postFinish: () => Promise.reject(httpError(409)) });
    await expect(sync.finish(7, {})).rejects.toMatchObject({ status: 409 });
    expect(store.map.size).toBe(0);
  });
});

describe('v2-Ereignisse', () => {
  it('Intervall und RIR offline einreihen, zweimal zustellen ohne Doppelbuchung, vor dem Abschluss', async () => {
    const store = memoryStore([]);
    const offline = Object.assign(new Error('offline'), {});
    const calls = [];
    const sync = createSetSync({
      store,
      handlers: {
        postInterval: async () => {
          throw offline;
        },
        postRpe: async () => {
          throw offline;
        },
      },
    });
    await sync.event(7, 'interval', { exercise_id: 'laufen', event_id: 'e-1-xxxxx', seq: 1 });
    await sync.event(7, 'interval', { exercise_id: 'laufen', event_id: 'e-2-xxxxx', seq: 2 });
    await sync.event(7, 'rpe', { exercise_id: 'bank', rpe: null, rir: 0, event_id: 'r-1-xxxxx' });
    expect(store.map.size).toBe(2); // letzter Stand je Übung
    await store.put({ key: 'u1:s7:finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} });

    const handlers = {
      postInterval: async (_s, p) => calls.push(`interval:${p.seq}`),
      postRpe: async (_s, p) => calls.push(`rpe:${p.rir}`),
      postFinish: async () => calls.push('finish'),
    };
    await replayWith(store, handlers, 1);
    await replayWith(store, handlers, 1);
    expect([...calls].sort()).toEqual(['finish', 'interval:2', 'rpe:0']);
    expect(calls[calls.length - 1]).toBe('finish');
    expect(store.map.size).toBe(0);
  });

  it('Ereignisse zählen nicht als Sätze', () => {
    const merged = mergeQueuedSets([], [{ sessionId: 7, operation: 'interval', payload: { exercise_id: 'laufen' } }], 7);
    expect(merged).toEqual([]);
  });
});
