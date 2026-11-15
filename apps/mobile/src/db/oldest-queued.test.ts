import { randomUUID } from "node:crypto";
import type { FakeDatabase } from "./testing/fake-database";
import { flush, recordMakola } from "./testing/photo-helpers";
import { USER_B, makeHarness, seedItems } from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;

const T = (h: number, m = 0) =>
  `2026-11-14T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`;

function watch(h: Harness) {
  const calls: (string | null)[] = [];
  const stop = h.layer.watchOldestQueuedAt((at) => calls.push(at));
  return { calls, stop, last: () => calls[calls.length - 1] };
}

const shift = (db: FakeDatabase, id: string, openedAt: unknown) =>
  db.execute(
    "INSERT INTO shifts (id, opened_at, opening_float) VALUES (?,?,0)",
    [id, openedAt],
  );
const sale = (db: FakeDatabase, id: string, deviceTime: unknown) =>
  db.execute("INSERT INTO sales (id, device_time) VALUES (?,?)", [
    id,
    deviceTime,
  ]);
const line = (db: FakeDatabase, id: string, saleId: string) =>
  db.execute(
    "INSERT INTO sale_lines (id, sale_id, quantity, charged_unit_price) VALUES (?,?,1,100)",
    [id, saleId],
  );
const refundRow = (db: FakeDatabase, id: string, deviceTime: unknown) =>
  db.execute("INSERT INTO refunds (id, device_time) VALUES (?,?)", [
    id,
    deviceTime,
  ]);
const submission = (db: FakeDatabase, id: string, createdAt: unknown) =>
  db.execute(
    "INSERT INTO purchase_submissions (id, created_at, captured_at, unit_cost) VALUES (?,?,?,5)",
    [id, createdAt, "2000-01-01T00:00:00.000Z"],
  );

/** Completes the oldest queued transaction (as a successful upload does). */
async function uploadOne(db: FakeDatabase) {
  const tx = await db.getNextCrudTransaction();
  await tx!.complete();
}

async function uploadAll(db: FakeDatabase) {
  while ((await db.getUploadQueueStats()).count > 0) await uploadOne(db);
}

/** The callbacks of a watch after its first read. */
async function first(h: Harness) {
  const w = watch(h);
  await flush();
  w.stop();
  return w.calls;
}

describe("watchOldestQueuedAt [161]", () => {
  it("A1: an empty queue gives null, called asynchronously", async () => {
    const h = makeHarness();
    const calls: (string | null)[] = [];
    h.layer.watchOldestQueuedAt((at) => calls.push(at));
    expect(calls).toEqual([]);
    await flush();
    expect(calls).toEqual([null]);
  });

  it("A2: a shift open gives opened_at", async () => {
    const h = makeHarness();
    await shift(h.db, "s1", T(8));
    expect(await first(h)).toEqual([T(8)]);
  });

  it("A3: a close still queued after the open uploaded gives closed_at", async () => {
    const h = makeHarness();
    await shift(h.db, "s1", T(8));
    await uploadAll(h.db);
    await h.db.execute("UPDATE shifts SET closed_at = ? WHERE id = 's1'", [
      T(17),
    ]);
    expect(await first(h)).toEqual([T(17)]);
  });

  it("A4: a shift with PUT and PATCH both queued gives the earlier time", async () => {
    const h = makeHarness();
    await shift(h.db, "s1", T(8));
    await h.db.execute("UPDATE shifts SET closed_at = ? WHERE id = 's1'", [
      T(17),
    ]);
    expect((await h.db.getQueueEntries()).map((e) => e.op)).toEqual([
      "PUT",
      "PATCH",
    ]);
    expect(await first(h)).toEqual([T(8)]);
    // both really count: a close earlier than the open wins
    const g = makeHarness();
    await shift(g.db, "s1", T(20));
    await g.db.execute("UPDATE shifts SET closed_at = ? WHERE id = 's1'", [
      T(9),
    ]);
    expect(await first(g)).toEqual([T(9)]);
  });

  it("A5: a sale with 2 lines gives the sale's device_time; a line without its sale is ignored", async () => {
    const h = makeHarness();
    await sale(h.db, "a", T(9));
    await line(h.db, "l1", "a");
    await line(h.db, "l2", "a");
    await line(h.db, "orphan", "missing");
    expect(await first(h)).toEqual([T(9)]);
    const g = makeHarness();
    await line(g.db, "orphan", "missing");
    expect(await first(g)).toEqual([null]);
  });

  it("A5b: a sale_lines entry uses the parent sale's time even when the sale is not queued", async () => {
    const h = makeHarness();
    h.db.applyServerRows("sales", [{ id: "a", device_time: T(6) }]);
    await line(h.db, "l1", "a");
    expect(await first(h)).toEqual([T(6)]);
  });

  it("A6: a refund gives its device_time", async () => {
    const h = makeHarness();
    await refundRow(h.db, "r1", T(11));
    expect(await first(h)).toEqual([T(11)]);
  });

  it("A7: a Makola submission gives created_at, not captured_at, also while its photo is pending", async () => {
    const h = makeHarness();
    const { id } = await recordMakola(h, { n: 1 });
    await h.db.execute(
      "UPDATE purchase_submissions SET captured_at = ?, created_at = ? WHERE id = ?",
      [T(9), T(10), id],
    );
    expect(h.db.rows("photo_uploads")[0]?.status).toBe("pending");
    expect(await first(h)).toEqual([T(10)]);
  });

  it("A8: a Melchior submission of a new item gives the submission's created_at", async () => {
    const h = makeHarness({ now: () => T(9, 30) });
    await h.layer.submissions.record({
      mode: "melchior",
      newItem: { name: "New", barcode: "999", unit: "u" },
      quantity: 1,
      unitCost: 5,
    });
    const tables = (await h.db.getQueueEntries()).map((e) => e.table).sort();
    expect(tables).toEqual(["items", "purchase_submissions"]);
    expect(await first(h)).toEqual([T(9, 30)]);
  });

  it("A9: the earliest of three tables wins; after it uploads the next; after all, null", async () => {
    const h = makeHarness();
    await refundRow(h.db, "r", T(9)); // earliest, queued first
    await sale(h.db, "s", T(10));
    await submission(h.db, "p", T(11));
    const w = watch(h);
    await flush();
    expect(w.calls).toEqual([T(9)]);
    await uploadOne(h.db);
    await flush();
    expect(w.calls).toEqual([T(9), T(10)]);
    await uploadOne(h.db);
    await flush();
    expect(w.calls).toEqual([T(9), T(10), T(11)]);
    await uploadOne(h.db);
    await flush();
    expect(w.calls).toEqual([T(9), T(10), T(11), null]);
    w.stop();
  });

  it("A10: a sales PATCH, an unlisted table, an items PUT and a DELETE alone each give null", async () => {
    const h = makeHarness();
    h.db.applyServerRows("sales", [{ id: "a", device_time: T(1) }]);
    await h.db.execute("UPDATE sales SET payment_method = 'card' WHERE id='a'");
    expect(await first(h)).toEqual([null]);
    const g = makeHarness();
    await g.db.execute("INSERT INTO items (id, name) VALUES ('i', 'x')");
    expect(await first(g)).toEqual([null]);
    const k = makeHarness();
    k.db.applyServerRows("sales", [{ id: "a", device_time: T(1) }]);
    await k.db.execute("DELETE FROM sales WHERE id = 'a'");
    expect(await first(k)).toEqual([null]);
    const m = makeHarness();
    await m.db.execute(
      "INSERT INTO failed_uploads (id, table_name) VALUES ('f', 'sales')",
    );
    expect(await first(m)).toEqual([null]);
  });

  it("A11: Postgres and ISO forms compare by instant and come back as ISO UTC", async () => {
    const h = makeHarness();
    await sale(h.db, "a", "2026-11-14 12:05:00+02");
    await sale(h.db, "b", "2026-11-14T10:00:00.000Z");
    expect(await first(h)).toEqual(["2026-11-14T10:00:00.000Z"]);
    const g = makeHarness();
    await sale(g.db, "a", "2026-11-14 12:05:00+00");
    expect(await first(g)).toEqual(["2026-11-14T12:05:00.000Z"]);
  });

  it.each([["not a date"], [""], [null]])(
    "A12: an unreadable time %j is skipped, the others still count",
    async (bad) => {
      const h = makeHarness();
      await sale(h.db, "bad", bad);
      await refundRow(h.db, "ok", T(14));
      expect(await first(h)).toEqual([T(14)]);
      const g = makeHarness();
      await sale(g.db, "bad", bad);
      expect(await first(g)).toEqual([null]);
    },
  );

  it("A13: a time 2 days in the future is returned as it is", async () => {
    const h = makeHarness();
    await sale(h.db, "a", "2026-11-16T10:00:00.000Z");
    expect(await first(h)).toEqual(["2026-11-16T10:00:00.000Z"]);
  });

  it("A14: a rejected sale leaves the queue; the watch calls back null", async () => {
    const h = makeHarness({ userId: USER_B });
    const items = seedItems(h.db);
    await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: items.milk, quantity: 1, chargedUnitPrice: 5 }],
    });
    const w = watch(h);
    await flush();
    expect(w.calls).toEqual(["2026-11-14T10:00:00.000Z"]);
    h.server.failNext("POST sales", {
      status: 403,
      body: {
        code: "42501",
        message: "new row violates row-level security policy",
      },
    });
    await h.layer.connector.uploadData(h.db);
    await flush();
    expect(h.db.rows("failed_uploads").length).toBeGreaterThan(0);
    expect(w.calls).toEqual(["2026-11-14T10:00:00.000Z", null]);
    w.stop();
  });

  it("A15: clearLocalData with discardPending calls back null", async () => {
    const h = makeHarness();
    await sale(h.db, "a", T(9));
    const w = watch(h);
    await flush();
    await h.layer.clearLocalData({ discardPending: true });
    await flush();
    expect(w.calls).toEqual([T(9), null]);
    w.stop();
  });

  it("W1: two writes in one transaction give no duplicate callback", async () => {
    const h = makeHarness();
    const w = watch(h);
    await flush();
    await h.db.writeTransaction(async (tx) => {
      await tx.execute("INSERT INTO sales (id, device_time) VALUES ('a', ?)", [
        T(9),
      ]);
      await tx.execute(
        "INSERT INTO refunds (id, device_time) VALUES ('r', ?)",
        [T(9)],
      );
    });
    await flush();
    expect(w.calls).toEqual([null, T(9)]);
    w.stop();
  });

  it("W2: a newer record changes the queue but not the oldest: no extra callback", async () => {
    const h = makeHarness();
    await sale(h.db, "a", T(9));
    const w = watch(h);
    await flush();
    await sale(h.db, "b", T(10));
    await flush();
    expect(w.calls).toEqual([T(9)]);
    w.stop();
  });

  it("W3: of two overlapping reads only the later result is delivered", async () => {
    const h = makeHarness();
    await sale(h.db, "a", T(9));
    const w = watch(h);
    await flush();
    const real = h.db.getQueueEntries.bind(h.db);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const spy = jest
      .spyOn(h.db, "getQueueEntries")
      .mockImplementationOnce(async () => {
        const stale = await real(); // the queue as it was
        await held;
        return stale;
      });
    await sale(h.db, "b", T(8)); // read 1 starts and is held (its entries lack b)
    await flush();
    spy.mockRestore();
    await refundRow(h.db, "r", T(7)); // read 2 completes first
    await flush();
    expect(w.calls).toEqual([T(9), T(7)]);
    release(); // read 1 now finishes: its result is dropped
    await flush();
    expect(w.calls).toEqual([T(9), T(7)]);
    w.stop();
  });

  it("W4: a rejected read gives no callback and the next refresh recovers", async () => {
    const h = makeHarness();
    await sale(h.db, "a", T(9));
    const w = watch(h);
    await flush();
    const spy = jest
      .spyOn(h.db, "getQueueEntries")
      .mockRejectedValueOnce(new Error("boom"));
    await refundRow(h.db, "r", T(5));
    await flush();
    expect(w.calls).toEqual([T(9)]);
    spy.mockRestore();
    await refundRow(h.db, "r2", T(6));
    await flush();
    expect(w.calls).toEqual([T(9), T(5)]);
    w.stop();
  });

  it("W5: failReads gives no callback and no error, and a later change recovers", async () => {
    const h = makeHarness();
    h.db.failReads = new Error("down");
    const w = watch(h);
    await flush();
    expect(w.calls).toEqual([]);
    await expect(h.db.getQueueEntries()).rejects.toThrow("down");
    h.db.failReads = null;
    await sale(h.db, "a", T(9));
    await flush();
    expect(w.calls).toEqual([T(9)]);
    w.stop();
  });

  it("W6: unsubscribe stops callbacks, also before the first one, and twice is fine", async () => {
    const h = makeHarness();
    const early = watch(h);
    early.stop();
    await flush();
    expect(early.calls).toEqual([]);
    const w = watch(h);
    await flush();
    w.stop();
    expect(() => w.stop()).not.toThrow();
    await sale(h.db, "a", T(9));
    await flush();
    expect(w.calls).toEqual([null]);
  });

  it("W7: a synchronous throw from the SDK reaches the caller", () => {
    const h = makeHarness();
    jest.spyOn(h.db, "watchQueuedIds").mockImplementation(() => {
      throw new Error("sync");
    });
    expect(() => h.layer.watchOldestQueuedAt(() => undefined)).toThrow("sync");
  });

  it("S1: 1,000 queued rows (mixed, some unreadable) give the right value with at most 5 row SELECTs", async () => {
    const h = makeHarness();
    await h.db.writeTransaction(async (tx) => {
      for (let i = 0; i < 1000; i++) {
        const when = i === 776 ? T(3) : i % 10 === 0 ? "junk" : T(12, i % 50);
        switch (i % 4) {
          case 0:
            await tx.execute(
              "INSERT INTO sales (id, device_time) VALUES (?,?)",
              [`s${i}`, when],
            );
            break;
          case 1:
            await tx.execute(
              "INSERT INTO sale_lines (id, sale_id, quantity) VALUES (?,?,1)",
              [`l${i}`, `s${i - 1}`],
            );
            break;
          case 2:
            await tx.execute(
              "INSERT INTO refunds (id, device_time) VALUES (?,?)",
              [`r${i}`, when],
            );
            break;
          default:
            await tx.execute(
              "INSERT INTO purchase_submissions (id, created_at) VALUES (?,?)",
              [`p${i}`, when],
            );
        }
      }
    });
    expect((await h.db.getQueueEntries()).length).toBe(1000);
    const spy = jest.spyOn(h.db, "getAll");
    expect(await first(h)).toEqual([T(3)]);
    const sql = spy.mock.calls.map((c) => String(c[0]));
    expect(sql.length).toBeLessThanOrEqual(5);
    for (const s of sql) {
      expect(s.trimStart().toUpperCase().startsWith("SELECT")).toBe(true);
      expect(s).not.toContain("ps_crud");
      expect(s).not.toMatch(/unit_cost|total_paid|charged_unit_price/);
    }
  });
});
