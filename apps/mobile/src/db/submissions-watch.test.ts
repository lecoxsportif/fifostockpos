import { randomUUID } from "node:crypto";
import type { MySubmissionRow } from "./data-layer";
import type { FakeDatabase } from "./testing/fake-database";
import { USER_A, USER_B, makeHarness } from "./testing/harness";
import { flush, idN, recordMakola } from "./testing/photo-helpers";

type Harness = ReturnType<typeof makeHarness>;

function sub(over: Record<string, unknown>) {
  return {
    id: randomUUID(),
    mode: "melchior",
    item_id: randomUUID(),
    quantity: 1,
    unit_cost: 100,
    total_paid: null,
    photo_path: null,
    buyer_id: USER_A,
    captured_at: "2026-11-14T10:00:00.000Z",
    gps_latitude: null,
    gps_longitude: null,
    status: "pending",
    rejection_reason: null,
    created_at: "2026-11-14T10:00:00.000Z",
    ...over,
  };
}

function watchMine(h: Harness) {
  const calls: MySubmissionRow[][] = [];
  const stop = h.layer.submissions.watchMine((rows) => calls.push(rows));
  return { calls, stop, last: () => calls[calls.length - 1] };
}

function watchIds(db: FakeDatabase, table: string, signal?: AbortSignal) {
  const calls: string[][] = [];
  db.watchQueuedIds(table, (ids) => calls.push(ids), { signal });
  return calls;
}

const put = (db: FakeDatabase, table: string, id: string) =>
  db.execute(`INSERT INTO ${table} (id) VALUES (?)`, [id]);

const save = (h: Harness) =>
  h.layer.submissions.record({
    mode: "melchior",
    itemId: randomUUID(),
    quantity: 2,
    unitCost: 100,
  });

describe("submissions.watchMine and watchQueuedIds [143]", () => {
  it("A1: a saved row is queued and no callback after the save has it unqueued", async () => {
    const h = makeHarness();
    const w = watchMine(h);
    await flush();
    expect(w.last()).toEqual([]);
    const id = await save(h);
    await flush();
    const after = w.calls.filter((rows) => rows.length > 0);
    expect(after.length).toBeGreaterThan(0);
    for (const rows of after) {
      expect(rows.map((r) => [r.submission.id, r.queued])).toEqual([
        [id, true],
      ]);
    }
    expect(h.server.requests).toHaveLength(0);
    w.stop();
  });

  it("A2: a synced row is not queued and keeps status and reason", async () => {
    const h = makeHarness();
    h.db.applyServerRows("purchase_submissions", [
      sub({ id: idN(1), status: "rejected", rejection_reason: "blurry" }),
    ]);
    const w = watchMine(h);
    await flush();
    expect(w.last()).toHaveLength(1);
    expect(w.last()![0]).toMatchObject({
      queued: false,
      submission: { status: "rejected", rejectionReason: "blurry" },
    });
    w.stop();
  });

  it("A3: after the connector uploads the row the same subscription flips it to unqueued", async () => {
    const h = makeHarness();
    const id = await save(h);
    const w = watchMine(h);
    await flush();
    expect(w.last()![0]).toMatchObject({ queued: true });
    await h.layer.connector.uploadData(h.db);
    await flush();
    expect(w.last()!.map((r) => [r.submission.id, r.queued])).toEqual([
      [id, false],
    ]);
    w.stop();
  });

  it("A4: a Makola row is queued", async () => {
    const h = makeHarness();
    const w = watchMine(h);
    const rec = await recordMakola(h, { n: 1 });
    await flush();
    expect(w.last()!.map((r) => [r.submission.id, r.queued])).toEqual([
      [rec.id, true],
    ]);
    w.stop();
  });

  it("A5: another buyer's rows are absent, queued or synced, any status", async () => {
    const h = makeHarness();
    h.db.applyServerRows("purchase_submissions", [
      sub({ id: idN(1), buyer_id: USER_B, status: "approved" }),
      sub({ id: idN(2), buyer_id: USER_B, status: "rejected" }),
      sub({ id: idN(3), buyer_id: USER_A }),
    ]);
    await h.db.execute(
      "INSERT INTO purchase_submissions (id, buyer_id, item_id, captured_at) VALUES (?, ?, ?, ?)",
      [idN(4), USER_B, idN(9), "2026-11-14T10:00:00.000Z"],
    );
    const w = watchMine(h);
    await flush();
    expect(w.last()!.map((r) => r.submission.id)).toEqual([idN(3)]);
    w.stop();
    // a subscription made for the other user sees only theirs
    h.session.userId = USER_B;
    const other = watchMine(h);
    await flush();
    expect(other.last()!.map((r) => r.submission.id)).toEqual([
      idN(1),
      idN(2),
      idN(4),
    ]);
    other.stop();
  });

  it("A6: itemName is null without an item row or with a NULL name, the name otherwise", async () => {
    const h = makeHarness();
    const known = randomUUID();
    const unnamed = randomUUID();
    const empty = randomUUID();
    h.db.applyServerRows("items", [
      { id: known, name: "Tomato Paste", unit: "tin", active: 1 },
      { id: unnamed, name: null, unit: "tin", active: 1 },
      { id: empty, name: "", unit: "tin", active: 1 },
    ]);
    h.db.applyServerRows("purchase_submissions", [
      sub({ id: idN(1), item_id: known }),
      sub({ id: idN(2), item_id: randomUUID() }),
      sub({ id: idN(3), item_id: unnamed }),
      sub({ id: idN(4), item_id: empty }),
    ]);
    const w = watchMine(h);
    await flush();
    expect(w.last()!.map((r) => [r.submission.id, r.itemName])).toEqual([
      [idN(1), "Tomato Paste"],
      [idN(2), null],
      [idN(3), null],
      [idN(4), ""],
    ]);
    w.stop();
  });

  it("A7: a new-item Melchior submission is queued and carries the new item's name", async () => {
    const h = makeHarness();
    const w = watchMine(h);
    await flush();
    await h.layer.submissions.record({
      mode: "melchior",
      newItem: { name: "Sardines", barcode: "999", unit: "125g tin" },
      quantity: 24,
      unitCost: 3200,
    });
    await flush();
    expect(w.last()).toHaveLength(1);
    expect(w.last()![0]).toMatchObject({ queued: true, itemName: "Sardines" });
    for (const rows of w.calls) {
      for (const r of rows) expect(r.queued).toBe(true);
    }
    w.stop();
  });

  it("A8: only a queued PUT is queued; a PATCH-only row is not; a queued id without a row adds nothing", async () => {
    const h = makeHarness();
    h.db.applyServerRows("purchase_submissions", [sub({ id: idN(1) })]);
    await h.db.execute(
      "UPDATE purchase_submissions SET rejection_reason = 'x' WHERE id = ?",
      [idN(1)],
    );
    expect(h.db.rows("ps_crud").map((r) => r.op)).toEqual(["PATCH"]);
    // a queued PUT whose row is gone again
    await h.db.execute(
      "INSERT INTO purchase_submissions (id, buyer_id) VALUES (?, ?)",
      [idN(2), USER_A],
    );
    await h.db.execute("DELETE FROM purchase_submissions WHERE id = ?", [
      idN(2),
    ]);
    expect(await h.db.getQueuedIds("purchase_submissions")).toEqual([idN(2)]);
    const w = watchMine(h);
    await flush();
    expect(w.last()!.map((r) => [r.submission.id, r.queued])).toEqual([
      [idN(1), false],
    ]);
    w.stop();
  });

  it("A9: same captured_at comes back in id order; mixed formats are ordered by instant", async () => {
    const h = makeHarness();
    h.db.applyServerRows("purchase_submissions", [
      sub({ id: idN(1), captured_at: "2026-11-14T09:00:00.000Z" }),
      sub({ id: idN(3), captured_at: "2026-11-14T10:05:00.000Z" }),
      sub({ id: idN(2), captured_at: "2026-11-14 10:05:00+00" }),
      sub({ id: idN(4), captured_at: "2026-11-13T23:59:59.000Z" }),
    ]);
    const w = watchMine(h);
    await flush();
    expect(w.last()!.map((r) => r.submission.id)).toEqual([
      idN(2),
      idN(3),
      idN(1),
      idN(4),
    ]);
    w.stop();
  });

  it("A10: watchQueuedIds lists only the asked table, PUT only, unique, oldest first", async () => {
    const h = makeHarness();
    h.db.applyServerRows("purchase_submissions", [sub({ id: idN(5) })]);
    await put(h.db, "purchase_submissions", idN(2));
    await put(h.db, "items", idN(7));
    await put(h.db, "purchase_submissions", idN(1));
    await h.db.execute(
      "UPDATE purchase_submissions SET status = 'x' WHERE id = ?",
      [idN(5)],
    );
    await h.db.execute("DELETE FROM purchase_submissions WHERE id = ?", [
      idN(5),
    ]);
    // a second PUT of a record that already has one
    await h.db.execute("DELETE FROM purchase_submissions WHERE id = ?", [
      idN(2),
    ]);
    await put(h.db, "purchase_submissions", idN(2));
    const calls = watchIds(h.db, "purchase_submissions");
    await flush();
    expect(calls).toEqual([[idN(2), idN(1)]]);
    expect(await h.db.getQueuedIds("items")).toEqual([idN(7)]);
  });

  it("A11: 150 queued PUTs all come back; an empty queue gives []", async () => {
    const h = makeHarness();
    const empty = watchIds(h.db, "purchase_submissions");
    await flush();
    expect(empty).toEqual([[]]);
    await h.db.writeTransaction(async (tx) => {
      for (let n = 1; n <= 150; n++) {
        await tx.execute("INSERT INTO purchase_submissions (id) VALUES (?)", [
          idN(n),
        ]);
      }
    });
    const calls = watchIds(h.db, "purchase_submissions");
    await flush();
    const ids = calls[calls.length - 1]!;
    expect(ids).toHaveLength(150);
    expect(ids[0]).toBe(idN(1));
    expect(ids[149]).toBe(idN(150));
  });

  it("A12: watchQueuedIds calls nothing after the signal aborts, even before the first callback", async () => {
    const h = makeHarness();
    const controller = new AbortController();
    const calls = watchIds(h.db, "purchase_submissions", controller.signal);
    controller.abort();
    await flush();
    expect(calls).toEqual([]);
    const second = new AbortController();
    const live = watchIds(h.db, "purchase_submissions", second.signal);
    await flush();
    second.abort();
    await put(h.db, "purchase_submissions", idN(1));
    expect(live).toEqual([[]]);
  });

  it("A13: unsubscribing stops callbacks, also before the first one; twice is harmless", async () => {
    const h = makeHarness();
    const early = watchMine(h);
    early.stop();
    await flush();
    expect(early.calls).toEqual([]);

    const w = watchMine(h);
    await flush();
    const seen = w.calls.length;
    w.stop();
    expect(() => w.stop()).not.toThrow();
    await save(h);
    await flush();
    expect(w.calls).toHaveLength(seen);
  });

  it("A14: an unsubscribe while the first read is in flight drops its result", async () => {
    const h = makeHarness();
    const w = watchMine(h);
    await Promise.resolve();
    await Promise.resolve();
    w.stop();
    await flush();
    expect(w.calls).toEqual([]);
  });

  it("A15: clearLocalData with a live subscription calls back with []", async () => {
    const h = makeHarness();
    await save(h);
    const w = watchMine(h);
    await flush();
    expect(w.last()).toHaveLength(1);
    await h.layer.clearLocalData({ discardPending: true });
    await flush();
    expect(w.last()).toEqual([]);
    w.stop();
  });

  it("A16: a rejected queue read gives no callback and no unhandled rejection, and the next refresh recovers", async () => {
    const h = makeHarness();
    const unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    try {
      h.db.failReads = new Error("read failed");
      const w = watchMine(h);
      await flush();
      expect(w.calls).toEqual([]);
      h.db.failReads = null;
      await save(h);
      await flush();
      expect(w.last()).toHaveLength(1);
      expect(w.last()![0]!.queued).toBe(true);
      w.stop();
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("A17: 1,000 rows come back in order with no per-row statement", async () => {
    const h = makeHarness();
    const rows = [];
    for (let n = 1; n <= 1000; n++) {
      const minute = String(n % 60).padStart(2, "0");
      rows.push(
        sub({
          id: idN(n),
          captured_at:
            n % 2 === 0
              ? `2026-11-14T10:${minute}:00.000Z`
              : `2026-11-14 10:${minute}:00+00`,
        }),
      );
    }
    h.db.applyServerRows("purchase_submissions", rows);
    await h.db.writeTransaction(async (tx) => {
      for (let n = 1; n <= 1000; n += 10) {
        await tx.execute(
          "INSERT INTO purchase_submissions (id, buyer_id, captured_at) VALUES (?, ?, ?)",
          [idN(2000 + n), USER_A, "2026-11-14T09:00:00.000Z"],
        );
      }
    });
    const spy = jest.spyOn(h.db as unknown as { all: () => unknown }, "all");
    const w = watchMine(h);
    await flush();
    expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
    spy.mockRestore();
    const got = w.last()!;
    expect(got).toHaveLength(1100);
    const key = (r: MySubmissionRow) =>
      r.submission.capturedAt.slice(0, 19).replace("T", " ");
    for (let i = 1; i < got.length; i++) {
      const a = got[i - 1]!;
      const b = got[i]!;
      expect(key(a) >= key(b)).toBe(true);
      if (key(a) === key(b))
        expect(a.submission.id < b.submission.id).toBe(true);
    }
    expect(got.filter((r) => r.queued)).toHaveLength(100);
    w.stop();
  });
});
