import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSetSync, replayWith, setQueueUser } from './offlineQueue.js';

// P1.1 Regression: Letzte Änderung vor dem Abschluss darf nie verloren gehen.
// Ein Fake-Server mit manuell auflösbaren Requests: Satzänderungen, die nach
// dem Abschluss ankommen, scheitern wie in sessions.js mit 409.

function memoryStore() {
  const map = new Map();
  return {
    map,
    get: async (key) => map.get(key),
    getAll: async () => [...map.values()],
    put: async (entry) => void map.set(entry.key, { ...entry }),
    remove: async (key) => void map.delete(key),
    removeIfUnchanged: async (key, rev) => {
      if (map.get(key)?.rev === rev) map.delete(key);
    },
    markFailed: async (key, rev, status) => {
      if (map.get(key)?.rev === rev) map.set(key, { ...map.get(key), failed: status });
    },
  };
}

const conflict = () => Object.assign(new Error('session finished'), { status: 409 });

function fakeServer() {
  const sets = new Map();
  const rir = new Map();
  const intervals = new Map();
  const calls = [];
  const holds = new Map();
  let finished = null;

  // Nächsten Request dieses Typs offen halten, bis release() kommt.
  function hold(kind) {
    let release;
    const gate = new Promise((r) => (release = r));
    holds.set(kind, gate);
    return { release };
  }
  async function arrive(kind, apply) {
    calls.push(kind);
    const gate = holds.get(kind);
    if (gate) {
      holds.delete(kind);
      await gate;
    }
    if (finished) throw conflict();
    apply();
    return { ok: true };
  }
  const k = (p) => `${p.exercise_id}:${p.set_number}`;
  return {
    calls,
    hold,
    get finished() {
      return finished;
    },
    handlers: {
      postSet: (_sid, p) => arrive('postSet', () => sets.set(k(p), p)),
      deleteSet: (_sid, p) => arrive('deleteSet', () => sets.delete(k(p))),
      postRpe: (_sid, p) => arrive('postRpe', () => rir.set(p.exercise_id, p.rir)),
      postInterval: (_sid, p) => arrive('postInterval', () => intervals.set(p.exercise_id, p.seq)),
      postFinish: async () => {
        calls.push('postFinish');
        if (finished) return { ...finished, already_finished: true };
        finished = {
          session_id: 7,
          summary: { sets: [...sets.values()], rir: Object.fromEntries(rir), intervals: Object.fromEntries(intervals) },
        };
        return finished;
      },
    },
  };
}

const payload = (reps, n = 1) => ({ exercise_id: 'row', set_number: n, reps, weight_kg: 20, duration_s: null });
const finishCount = (srv) => srv.calls.filter((c) => c === 'postFinish').length;

describe('P1.1 Abschluss wartet auf laufende Writes', () => {
  let srv;
  let store;
  let sync;

  beforeEach(() => {
    vi.useFakeTimers();
    setQueueUser(1);
    srv = fakeServer();
    store = memoryStore();
    sync = createSetSync({ store, handlers: srv.handlers, delayMs: 600 });
  });
  afterEach(() => {
    vi.useRealTimers();
    setQueueUser(null);
  });

  it('8 → 9 Wiederholungen: Debounce feuert, postSet hängt, finish wartet', async () => {
    await sync.save(7, payload(8));
    sync.saveLater(7, 'row:0', () => payload(9));
    const gate = srv.hold('postSet');
    await vi.advanceTimersByTimeAsync(600);
    expect(srv.calls.filter((c) => c === 'postSet')).toHaveLength(2);

    const done = sync.finish(7, { note: null });
    await vi.advanceTimersByTimeAsync(50);
    expect(finishCount(srv)).toBe(0);

    gate.release();
    const outcome = await done;
    expect(finishCount(srv)).toBe(1);
    expect(outcome.queued).toBe(false);
    expect(outcome.result.summary.sets.map((s) => s.reps)).toEqual([9]);
    expect(store.map.size).toBe(0);
  });

  it('Löschen hängt: Abschluss erst danach, Satz fehlt in der Summary', async () => {
    await sync.save(7, payload(8));
    const gate = srv.hold('deleteSet');
    const removing = sync.remove(7, { exercise_id: 'row', set_number: 1 });
    const done = sync.finish(7, {});
    await vi.advanceTimersByTimeAsync(50);
    expect(finishCount(srv)).toBe(0);
    gate.release();
    await removing;
    const outcome = await done;
    expect(outcome.result.summary.sets).toEqual([]);
    expect(finishCount(srv)).toBe(1);
  });

  it('RIR hängt: Abschluss erst danach', async () => {
    const gate = srv.hold('postRpe');
    const sending = sync.event(7, 'rpe', { exercise_id: 'row', rpe: null, rir: 2, event_id: 'rir-1' });
    const done = sync.finish(7, {});
    await vi.advanceTimersByTimeAsync(50);
    expect(finishCount(srv)).toBe(0);
    gate.release();
    await sending;
    expect((await done).result.summary.rir).toEqual({ row: 2 });
  });

  it('Intervall hängt: Abschluss erst danach', async () => {
    const gate = srv.hold('postInterval');
    const sending = sync.event(7, 'interval', { exercise_id: 'lauf', event_id: 'iv-1', seq: 3 });
    const done = sync.finish(7, {});
    await vi.advanceTimersByTimeAsync(50);
    expect(finishCount(srv)).toBe(0);
    gate.release();
    await sending;
    expect((await done).result.summary.intervals).toEqual({ lauf: 3 });
  });

  it('zwei schnelle Korrekturen: Reihenfolge bleibt, der letzte Stand gewinnt', async () => {
    await sync.save(7, payload(8));
    let reps = 9;
    sync.saveLater(7, 'row:0', () => payload(reps));
    const gate = srv.hold('postSet');
    await vi.advanceTimersByTimeAsync(600); // 9 unterwegs, hängt
    reps = 10;
    sync.saveLater(7, 'row:0', () => payload(reps));
    await vi.advanceTimersByTimeAsync(600); // 10 wartet hinter 9
    const done = sync.finish(7, {});
    await vi.advanceTimersByTimeAsync(50);
    expect(finishCount(srv)).toBe(0);
    gate.release();
    const outcome = await done;
    expect(outcome.result.summary.sets.map((s) => s.reps)).toEqual([10]);
    expect(finishCount(srv)).toBe(1);
  });

  it('Save → Delete → Save behält die Reihenfolge', async () => {
    const gate = srv.hold('postSet');
    const a = sync.save(7, payload(8));
    const b = sync.remove(7, { exercise_id: 'row', set_number: 1 });
    const c = sync.save(7, payload(11));
    gate.release();
    await Promise.all([a, b, c]);
    const outcome = await sync.finish(7, {});
    expect(outcome.result.summary.sets.map((s) => s.reps)).toEqual([11]);
  });

  it('ältere Antwort löscht keinen neueren Eintrag (Write-Ahead)', async () => {
    const offline = { ...srv.handlers, postSet: () => Promise.reject(new Error('offline')) };
    const s2 = createSetSync({ store, handlers: offline });
    await s2.save(7, payload(8));
    await s2.save(7, payload(9));
    expect([...store.map.values()].map((e) => e.payload.reps)).toEqual([9]);
    expect([...store.map.values()][0].userId).toBe(1);
  });
});

describe('P1.1 Konflikte beim Abschluss', () => {
  beforeEach(() => setQueueUser(1));
  afterEach(() => setQueueUser(null));

  it('abgewiesener Satz blockiert den Abschluss derselben Session, andere Session bleibt frei', async () => {
    const store = memoryStore();
    const calls = [];
    const handlers = {
      postSet: async (sid) => {
        if (sid === 7) throw Object.assign(new Error('bad'), { status: 422 });
      },
      postFinish: async (sid) => (calls.push(sid), { session_id: sid, summary: {} }),
    };
    const sync = createSetSync({ store, handlers });
    await sync.save(7, payload(8));
    await expect(sync.finish(7, {})).rejects.toMatchObject({ code: 'blocked' });
    expect(calls).toEqual([]);
    await sync.save(8, payload(8));
    expect((await sync.finish(8, {})).queued).toBe(false);
    expect(calls).toEqual([8]);
  });

  it('Replay: Abschluss einer verworfenen Session ist ein eigener Konflikt, kein Erfolg', async () => {
    const store = memoryStore();
    await store.put({ key: 'u1:s7:finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} });
    await replayWith(store, { postFinish: async () => { throw Object.assign(new Error('x'), { status: 409 }); } }, 1);
    expect(store.map.get('u1:s7:finish').failed).toBe('discarded');
  });

  it('Replay: Abschluss wartet, solange ein Satz derselben Session abgelehnt ist', async () => {
    const store = memoryStore();
    await store.put({ key: 'u1:s7:set:row:1', rev: 'a', userId: 1, sessionId: 7, operation: 'upsert', payload: payload(8), failed: 422 });
    await store.put({ key: 'u1:s7:finish', rev: 'f', userId: 1, sessionId: 7, operation: 'finish', payload: {} });
    const calls = [];
    await replayWith(store, { postFinish: async () => calls.push('finish') }, 1);
    expect(calls).toEqual([]);
    expect(store.map.has('u1:s7:finish')).toBe(true);
  });

  it('Replay: 429 bricht ab und meldet einen späteren Versuch', async () => {
    const store = memoryStore();
    await store.put({ key: 'u1:s7:set:row:1', rev: 'a', userId: 1, sessionId: 7, operation: 'upsert', payload: payload(8) });
    const result = await replayWith(store, { postSet: async () => { throw Object.assign(new Error('x'), { status: 429 }); } }, 1);
    expect(result.retry).toBe(true);
    expect(store.map.get('u1:s7:set:row:1').failed).toBeUndefined();
  });

  it('Altbestand ohne Account wird isoliert statt abgespielt', async () => {
    const store = memoryStore();
    await store.put({ key: '7:row:1', rev: 'a', sessionId: 7, operation: 'upsert', payload: payload(8) });
    const sent = [];
    await replayWith(store, { postSet: async (_s, p) => sent.push(p) }, 1);
    expect(sent).toEqual([]);
    expect(store.map.get('7:row:1').failed).toBe('legacy');
  });

  it('Altbestand mit Account bekommt den neuen Schlüssel und läuft weiter', async () => {
    const store = memoryStore();
    await store.put({ key: '7:row:1', rev: 'a', userId: 1, sessionId: 7, operation: 'upsert', payload: payload(8) });
    const sent = [];
    await replayWith(store, { postSet: async (_s, p) => sent.push(p.reps) }, 1);
    expect(sent).toEqual([8]);
    expect(store.map.size).toBe(0);
  });
});
