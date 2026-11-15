import type { SyncStatusInfo } from "./types";
import { SYNC_NOW_TIMEOUT_MS, type SyncNowResult } from "./index";
import { fakeSyncOnConnect } from "./testing/fake-sync";
import { USER_B, makeHarness } from "./testing/harness";

const DEFAULT: SyncStatusInfo = {
  connected: false,
  connecting: false,
  uploading: false,
  downloading: false,
  hasUploadError: false,
  hasDownloadError: false,
  lastSyncedAt: null,
};

afterEach(() => {
  jest.useRealTimers();
});

describe("watchStatus", () => {
  it("S1: calls back synchronously with the real status, then each distinct status with all seven fields", () => {
    const h = makeHarness();
    const at = new Date("2026-11-14T09:00:00Z");
    h.db.setStatus({ connected: true, lastSyncedAt: at });
    const seen: SyncStatusInfo[] = [];
    const stop = h.layer.watchStatus((s) => seen.push(s));
    expect(seen).toEqual([{ ...DEFAULT, connected: true, lastSyncedAt: at }]);

    h.db.setStatus({ connected: false, connecting: true });
    h.db.setStatus({ connected: true, connecting: false });
    h.db.setStatus({ uploading: true });
    h.db.setStatus({ uploading: false, hasUploadError: true });
    h.db.setStatus({ hasUploadError: false, hasDownloadError: true });
    h.db.setStatus({ downloading: true });
    h.db.setStatus({ connected: false, downloading: false });
    const base = { ...DEFAULT, lastSyncedAt: at };
    expect(seen.slice(1)).toEqual([
      { ...base, connected: false, connecting: true },
      { ...base, connected: true },
      { ...base, connected: true, uploading: true },
      { ...base, connected: true, hasUploadError: true },
      { ...base, connected: true, hasDownloadError: true },
      { ...base, connected: true, hasDownloadError: true, downloading: true },
      { ...base, connected: false, hasDownloadError: true },
    ]);
    stop();
  });

  it("S2: an equal status is not delivered again (lastSyncedAt compared by time)", () => {
    const h = makeHarness();
    const seen: SyncStatusInfo[] = [];
    h.layer.watchStatus((s) => seen.push(s));
    h.db.setStatus({});
    h.db.setStatus({ lastSyncedAt: new Date(1000) });
    h.db.setStatus({ lastSyncedAt: new Date(1000) });
    expect(seen).toHaveLength(2);
  });

  it("S3: each delivered status is a fresh object; mutating it changes nothing", () => {
    const h = makeHarness();
    h.db.setStatus({ lastSyncedAt: new Date(5000) });
    const seen: SyncStatusInfo[] = [];
    h.layer.watchStatus((s) => seen.push(s));
    seen[0]!.connected = true;
    seen[0]!.lastSyncedAt!.setTime(0);
    const fromStatus = h.layer.status();
    expect(fromStatus).toEqual({ ...DEFAULT, lastSyncedAt: new Date(5000) });
    fromStatus.uploading = true;
    expect(h.layer.status().uploading).toBe(false);
    h.db.setStatus({ downloading: true });
    expect(seen[1]).not.toBe(seen[0]);
  });

  it("S4: unsubscribe stops calls, is idempotent and releases the listener", () => {
    const h = makeHarness();
    const before = h.db.statusListenerCount();
    const a: SyncStatusInfo[] = [];
    const b: SyncStatusInfo[] = [];
    const stopA = h.layer.watchStatus((s) => a.push(s));
    h.layer.watchStatus((s) => b.push(s));
    expect(h.db.statusListenerCount()).toBe(before + 2);
    stopA();
    stopA();
    expect(h.db.statusListenerCount()).toBe(before + 1);
    h.db.setStatus({ connected: true });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
  });

  it("S5: after clearLocalData a subscribed watch gets the default disconnected status", async () => {
    const h = makeHarness();
    h.db.setStatus({ connected: true, lastSyncedAt: new Date(5000) });
    const seen: SyncStatusInfo[] = [];
    h.layer.watchStatus((s) => seen.push(s));
    await h.layer.clearLocalData();
    expect(seen[seen.length - 1]).toEqual(DEFAULT);
    expect(h.layer.status()).toEqual(DEFAULT);
  });

  it("S6: a status read that throws at start propagates and registers nothing; a later throw is skipped", () => {
    const h = makeHarness();
    const before = h.db.statusListenerCount();
    const real = h.db.status.bind(h.db);
    const spy = jest.spyOn(h.db, "status").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => h.layer.watchStatus(() => undefined)).toThrow("boom");
    expect(h.db.statusListenerCount()).toBe(before);
    spy.mockImplementation(real);

    const seen: SyncStatusInfo[] = [];
    h.layer.watchStatus((s) => seen.push(s));
    spy.mockImplementation(() => {
      throw new Error("later");
    });
    expect(() => h.db.setStatus({ connected: true })).not.toThrow();
    expect(seen).toHaveLength(1);
    spy.mockImplementation(real);
    h.db.setStatus({ downloading: true });
    expect(seen).toHaveLength(2);
  });
});

async function queuedShiftHarness() {
  const h = makeHarness();
  h.db.onConnect = fakeSyncOnConnect(h.db);
  h.db.setStatus({ connected: true });
  const id = await h.layer.shifts.open({ openingFloat: 5000 });
  return { h, id };
}

describe("syncNow", () => {
  it("N1: with one queued shift open, resolves done with pending 0 and the server holds it once", async () => {
    const { h, id } = await queuedShiftHarness();
    const result = await h.layer.syncNow();
    expect(result).toEqual({ kind: "done", pending: 0 });
    expect(h.db.connectCalls).toBe(1);
    expect(h.server.rowsOf("shifts")).toHaveLength(1);
    expect(h.server.rowsOf("shifts")[0]).toMatchObject({ id });
  });

  it("N2: offline resolves at once with no connect, also when connecting or signed out", async () => {
    const h = makeHarness();
    expect(await h.layer.syncNow()).toEqual({ kind: "offline" });
    h.db.setStatus({ connecting: true });
    expect(await h.layer.syncNow()).toEqual({ kind: "offline" });
    h.db.setStatus({ connected: true, connecting: false });
    await h.layer.clearLocalData();
    expect(await h.layer.syncNow()).toEqual({ kind: "offline" });
    expect(h.db.connectCalls).toBe(0);
  });

  it("N3: a different user gives failed without a connect", async () => {
    const h = makeHarness();
    await h.layer.connect();
    h.db.setStatus({ connected: true });
    const calls = h.db.connectCalls;
    const listeners = h.db.statusListenerCount();
    h.session.userId = USER_B;
    expect(await h.layer.syncNow()).toEqual({ kind: "failed" });
    expect(h.db.connectCalls).toBe(calls);
    expect(h.db.statusListenerCount()).toBe(listeners);
  });

  it("N4: a server 500 on the first entry resolves failed and the queue is unchanged", async () => {
    const { h } = await queuedShiftHarness();
    const queue = await h.db.getQueueEntries();
    h.server.failNext("POST shifts", { status: 500 });
    expect(await h.layer.syncNow()).toEqual({ kind: "failed" });
    expect(await h.db.getQueueEntries()).toEqual(queue);
    expect(h.db.statusListenerCount()).toBe(0);
  });

  it("N5: an upload error present before the call is ignored; a clean sync is done", async () => {
    const { h } = await queuedShiftHarness();
    h.db.setStatus({ hasUploadError: true });
    expect(await h.layer.syncNow()).toEqual({ kind: "done", pending: 0 });
  });

  it("N6: an already done-looking status with an unchanged lastSyncedAt is not done", async () => {
    jest.useFakeTimers();
    const h = makeHarness();
    const at = new Date(1000);
    h.db.setStatus({ connected: true, lastSyncedAt: at });
    const p = h.layer.syncNow();
    await jest.advanceTimersByTimeAsync(0);
    h.db.setStatus({ downloading: true });
    h.db.setStatus({ downloading: false });
    let result: SyncNowResult | null = null;
    void p.then((r) => (result = r));
    await jest.advanceTimersByTimeAsync(SYNC_NOW_TIMEOUT_MS - 1);
    expect(result).toBeNull();
    h.db.setStatus({ lastSyncedAt: new Date(2000) });
    await jest.advanceTimersByTimeAsync(0);
    expect(result).toEqual({ kind: "done", pending: 0 });
    expect(jest.getTimerCount()).toBe(0);
  });

  it("N7: resending after a reconnect never duplicates a row", async () => {
    const { h } = await queuedShiftHarness();
    expect(await h.layer.syncNow()).toEqual({ kind: "done", pending: 0 });
    expect(await h.layer.syncNow()).toEqual({ kind: "done", pending: 0 });
    expect(h.db.connectCalls).toBe(2);
    expect(h.server.rowsOf("shifts")).toHaveLength(1);
  });

  it("N8: times out at 30 s when the sync never reaches the state, and when connect never resolves", async () => {
    jest.useFakeTimers();
    const h = makeHarness();
    h.db.setStatus({ connected: true });
    const before = h.db.statusListenerCount();
    for (const hang of [false, true]) {
      h.db.onConnect = hang
        ? () => new Promise<void>(() => undefined)
        : undefined;
      const p = h.layer.syncNow();
      let result: SyncNowResult | null = null;
      void p.then((r) => (result = r));
      await jest.advanceTimersByTimeAsync(SYNC_NOW_TIMEOUT_MS - 1);
      expect(result).toBeNull();
      await jest.advanceTimersByTimeAsync(1);
      expect(result).toEqual({ kind: "timeout" });
      expect(h.db.statusListenerCount()).toBe(before);
      expect(jest.getTimerCount()).toBe(0);
      h.db.setStatus({ lastSyncedAt: new Date(hang ? 9000 : 5000) });
      expect(result).toEqual({ kind: "timeout" });
    }
  });

  it("N9: two calls share one promise and one connect; a later call starts a new attempt", async () => {
    const { h } = await queuedShiftHarness();
    const a = h.layer.syncNow();
    const b = h.layer.syncNow();
    expect(b).toBe(a);
    await a;
    expect(h.db.connectCalls).toBe(1);
    const c = h.layer.syncNow();
    expect(c).not.toBe(a);
    await c;
    expect(h.db.connectCalls).toBe(2);
  });

  it("N10: connecting with neither flag is not failed; connected and connecting both false is", async () => {
    jest.useFakeTimers();
    const h = makeHarness();
    h.db.setStatus({ connected: true });
    h.db.onConnect = async () => {
      h.db.setStatus({ connected: false, connecting: true });
    };
    const p = h.layer.syncNow();
    let result: SyncNowResult | null = null;
    void p.then((r) => (result = r));
    await jest.advanceTimersByTimeAsync(0);
    expect(result).toBeNull();
    h.db.setStatus({ connected: false, connecting: false });
    await jest.advanceTimersByTimeAsync(0);
    expect(result).toEqual({ kind: "failed" });
    expect(jest.getTimerCount()).toBe(0);
  });

  it("N11: a download error after connect resolves failed", async () => {
    const h = makeHarness();
    h.db.setStatus({ connected: true });
    h.db.onConnect = async () => {
      h.db.setStatus({ hasDownloadError: true });
    };
    expect(await h.layer.syncNow()).toEqual({ kind: "failed" });
  });

  it("N12: a connect that rejects resolves failed and releases everything", async () => {
    jest.useFakeTimers();
    const h = makeHarness();
    h.db.setStatus({ connected: true });
    h.db.onConnect = async () => {
      throw new Error("no credentials");
    };
    expect(await h.layer.syncNow()).toEqual({ kind: "failed" });
    expect(h.db.statusListenerCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("N13: clearLocalData while a sync now is in flight resolves failed and leaves nothing", async () => {
    jest.useFakeTimers();
    const h = makeHarness();
    h.db.setStatus({ connected: true });
    h.db.onConnect = async () => {
      h.db.setStatus({ connected: false, connecting: true });
    };
    const p = h.layer.syncNow();
    await jest.advanceTimersByTimeAsync(0);
    await h.layer.clearLocalData();
    expect(await p).toEqual({ kind: "failed" });
    expect(h.db.statusListenerCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("N14: a watchStatus subscriber registered before the call keeps receiving updates", async () => {
    const { h } = await queuedShiftHarness();
    const seen: SyncStatusInfo[] = [];
    h.layer.watchStatus((s) => seen.push(s));
    const listeners = h.db.statusListenerCount();
    await h.layer.syncNow();
    expect(h.db.statusListenerCount()).toBe(listeners);
    expect(seen.length).toBeGreaterThan(1);
    h.db.setStatus({ downloading: true });
    expect(seen[seen.length - 1]!.downloading).toBe(true);
  });
});
