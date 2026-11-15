import { randomUUID } from "node:crypto";
import { DifferentUserError, PendingUploadsError } from "./errors";
import { SCHEMA_DEF } from "./schema-def";
import { FakeDatabase } from "./testing/fake-database";
import { FakeServer } from "./testing/fake-server";
import {
  USER_A,
  USER_B,
  makeHarness,
  seedItems,
  settle,
} from "./testing/harness";

const sale = (h: ReturnType<typeof makeHarness>) =>
  h.layer.sales.record({
    shiftId: randomUUID(),
    paymentMethod: "cash",
    lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 10 }],
  });

const allTablesEmpty = (db: FakeDatabase) =>
  Object.keys(SCHEMA_DEF).every((t) => db.rows(t).length === 0) &&
  db.rows("ps_crud").length === 0;

describe("sign-out, owner and clearing [G]", () => {
  it("G1: clearLocalData calls disconnectAndClear and also empties failed_uploads and local_meta", async () => {
    const h = makeHarness();
    seedItems(h.db);
    await sale(h);
    h.server.failNext("POST sales", {
      status: 403,
      body: { code: "42501", message: "rls" },
    });
    await h.layer.connector.uploadData(h.db);
    expect(await h.layer.failedUploads.list()).not.toHaveLength(0);
    expect(h.db.rows("local_meta")).toHaveLength(1);
    expect(await h.layer.pendingCount()).toBe(0);

    await h.layer.clearLocalData();

    expect(h.db.disconnectAndClearCalls).toBe(1);
    expect(allTablesEmpty(h.db)).toBe(true);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("G2: clearLocalData with pending uploads throws PendingUploadsError and clears nothing, unless discardPending", async () => {
    const h = makeHarness();
    seedItems(h.db);
    await sale(h);
    const before = h.db.snapshot();

    const error = await h.layer.clearLocalData().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PendingUploadsError);
    expect((error as PendingUploadsError).pending).toBe(2);
    expect(h.db.disconnectAndClearCalls).toBe(0);
    expect(h.db.snapshot()).toEqual(before);

    await h.layer.clearLocalData({ discardPending: true });
    expect(h.db.disconnectAndClearCalls).toBe(1);
    expect(allTablesEmpty(h.db)).toBe(true);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("G3: user A writes and clears; user B opens the database and reads none of A's data", async () => {
    const db = new FakeDatabase();
    const a = makeHarness({ userId: USER_A, db });
    seedItems(db);
    await sale(a);
    await a.layer.clearLocalData({ discardPending: true });

    const b = makeHarness({ userId: USER_B, db });
    await b.layer.connect();
    for (const table of Object.keys(SCHEMA_DEF)) {
      if (table === "local_meta") continue;
      expect([table, db.rows(table)]).toEqual([table, []]);
    }
    expect(await b.layer.sales.list()).toEqual([]);
    expect(db.rows("local_meta")).toEqual([
      expect.objectContaining({ id: "owner_user_id", value: USER_B }),
    ]);
  });

  it("G4: user A's queue is not uploaded with B's token: connect throws DifferentUserError and uploadData throws without fetch", async () => {
    const db = new FakeDatabase();
    const server = new FakeServer();
    const a = makeHarness({ userId: USER_A, db, server });
    await sale(a);
    const queued = await a.layer.pendingCount();

    const b = makeHarness({ userId: USER_B, db, server });
    await expect(b.layer.connect()).rejects.toBeInstanceOf(DifferentUserError);
    expect(db.connector).toBeNull();
    await expect(b.layer.connector.uploadData(db)).rejects.toBeDefined();
    expect(server.requests).toHaveLength(0);
    expect(await b.layer.pendingCount()).toBe(queued); // not completed
    // B cannot write into A's database either
    await expect(sale(b)).rejects.toBeInstanceOf(DifferentUserError);

    // the owner can still upload
    await a.layer.connector.uploadData(db);
    expect(server.rowsOf("sales")).toHaveLength(1);
  });

  it("G4: the owner connects and the SDK gets the connector", async () => {
    const h = makeHarness();
    await h.layer.connect();
    await h.layer.connect(); // again for the same user is fine
    expect(h.db.connector).toBe(h.layer.connector);
    expect(await h.layer.connector.fetchCredentials()).toEqual({
      endpoint: "http://powersync.test",
      token: "token-1",
    });
  });

  it("G5: if disconnectAndClear rejects, clearLocalData rethrows and does not report success", async () => {
    const h = makeHarness();
    await h.layer.connect();
    h.db.failClear = new Error("SDK clear failed");
    await expect(h.layer.clearLocalData()).rejects.toThrow("SDK clear failed");
    // nothing else was reported as cleared: the owner is still recorded
    expect(h.db.rows("local_meta")).toHaveLength(1);
  });
});

describe("pending and status API [H]", () => {
  it("H1: pendingCount and watchPendingCount report the queued rows and 0 after upload", async () => {
    const h = makeHarness();
    const seen: number[] = [];
    const stop = h.layer.watchPendingCount((n) => seen.push(n));
    await settle();
    await sale(h); // a sale with 1 line counts 2
    await h.layer.shifts.open({ openingFloat: 0 });
    expect(await h.layer.pendingCount()).toBe(3);
    await h.layer.connector.uploadData(h.db);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(seen[0]).toBe(0);
    expect(seen).toContain(3);
    expect(seen[seen.length - 1]).toBe(0);

    stop();
    const length = seen.length;
    await sale(h);
    expect(seen).toHaveLength(length);
  });

  it("H2: status and watchStatus pass the SDK connection state and last synced time through", async () => {
    const h = makeHarness();
    expect(h.layer.status()).toEqual({
      connected: false,
      connecting: false,
      uploading: false,
      downloading: false,
      hasUploadError: false,
      hasDownloadError: false,
      lastSyncedAt: null,
    });
    const seen: unknown[] = [];
    const stop = h.layer.watchStatus((s) => seen.push(s));
    const at = new Date("2026-11-14T09:00:00Z");
    h.db.setStatus({ connected: true, lastSyncedAt: at });
    const flags = {
      connecting: false,
      uploading: false,
      downloading: false,
      hasUploadError: false,
      hasDownloadError: false,
    };
    expect(h.layer.status()).toEqual({
      connected: true,
      ...flags,
      lastSyncedAt: at,
    });
    expect(seen).toEqual([
      { connected: false, ...flags, lastSyncedAt: null },
      { connected: true, ...flags, lastSyncedAt: at },
    ]);
    stop();
    h.db.setStatus({ connected: false, lastSyncedAt: at });
    expect(seen).toHaveLength(2);
  });
});
