import { randomUUID } from "node:crypto";
import { DifferentUserError, ValidationError } from "./errors";
import type { SaleDetail, SaleListRow } from "./index";
import type { Row } from "./types";
import {
  USER_A,
  USER_B,
  makeHarness,
  seedItems,
  settle,
} from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;
type RefundInput = Parameters<Harness["layer"]["refunds"]["record"]>[0];

const MAX = 9007199254740991;

function setup(opts: { offline?: boolean } = {}) {
  const h = makeHarness();
  const items = seedItems(h.db);
  if (opts.offline !== false) {
    h.db.setStatus({ connected: false, lastSyncedAt: null }); // offline path
  }
  return { ...h, ...items };
}

/** A sale with one line of `quantity`; returns the ids. */
async function sellOne(
  h: ReturnType<typeof setup>,
  quantity = 5,
  over: { shiftId?: string } = {},
) {
  const lineId = randomUUID();
  const saleId = await h.layer.sales.record({
    shiftId: over.shiftId ?? randomUUID(),
    paymentMethod: "cash",
    lines: [{ id: lineId, itemId: h.milk, quantity, chargedUnitPrice: 100 }],
  });
  return { saleId, lineId };
}

const refund = (
  saleLineId: string,
  quantity: number,
  over: Partial<RefundInput> = {},
): RefundInput => ({
  saleLineId,
  quantity,
  reason: "damaged",
  refundMethod: "cash",
  ...over,
});

async function refusal(h: Harness, run: () => Promise<unknown>) {
  const before = h.db.snapshot();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ValidationError);
  expect(h.db.snapshot()).toEqual(before);
  return (error as ValidationError).issues;
}

const QTY = {
  path: ["quantity"],
  message: "refund exceeds the quantity still refundable",
};

function watchDetail(h: Harness, saleId: string) {
  const calls: (SaleDetail | null)[] = [];
  const errors: Error[] = [];
  const stop = h.layer.sales.watchDetail(
    saleId,
    (d) => calls.push(d),
    (e) => errors.push(e),
  );
  return { calls, errors, stop, last: () => calls[calls.length - 1] };
}

function watchList(h: Harness, shiftId: string) {
  const calls: SaleListRow[][] = [];
  const errors: Error[] = [];
  const stop = h.layer.sales.watchForShift(
    shiftId,
    (r) => calls.push(r),
    (e) => errors.push(e),
  );
  return { calls, errors, stop, last: () => calls[calls.length - 1] };
}

describe("refunds.record validation (#157)", () => {
  it.each(["", "   ", "\t", "\n", " "])(
    "a blank reason %j is refused with one issue",
    async (reason) => {
      const h = setup();
      const { lineId } = await sellOne(h);
      const issues = await refusal(h, () =>
        h.layer.refunds.record(refund(lineId, 1, { reason })),
      );
      expect(issues).toEqual([
        { path: ["reason"], message: "reason must not be blank" },
      ]);
    },
  );

  it("the stored reason is trimmed, 300 characters are stored and 301 refused", async () => {
    const h = setup();
    const { lineId } = await sellOne(h, 9);
    const id = await h.layer.refunds.record(
      refund(lineId, 1, { reason: "  too small  " }),
    );
    expect((await h.layer.refunds.get(id))?.reason).toBe("too small");
    const long = "r".repeat(300);
    const id2 = await h.layer.refunds.record(
      refund(lineId, 1, { reason: ` ${long} ` }),
    );
    expect((await h.layer.refunds.get(id2))?.reason).toBe(long);
    const issues = await refusal(h, () =>
      h.layer.refunds.record(refund(lineId, 1, { reason: "r".repeat(301) })),
    );
    expect(issues).toEqual([
      { path: ["reason"], message: "reason is too long" },
    ]);
  });

  it("refuses bad fields, all issues of one input, before the owner guard", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    for (const quantity of [0, 1.5, -1, MAX + 1]) {
      await refusal(h, () => h.layer.refunds.record(refund(lineId, quantity)));
    }
    await refusal(h, () =>
      h.layer.refunds.record(
        refund(lineId, 1, { refundMethod: "barter" as never }),
      ),
    );
    await refusal(h, () =>
      h.layer.refunds.record(refund(lineId, 1, { deviceTime: "yesterday" })),
    );
    await refusal(h, () =>
      h.layer.refunds.record(refund(lineId, 1, { id: "not-a-uuid" })),
    );
    await refusal(h, () => h.layer.refunds.record(refund("not-a-uuid", 1)));
    const issues = await refusal(h, () =>
      h.layer.refunds.record(refund(lineId, 0, { reason: " " })),
    );
    expect(issues.map((i) => i.path).sort()).toEqual([
      ["quantity"],
      ["reason"],
    ]);
    // validation comes before the owner guard
    const other = makeHarness({ userId: USER_B, db: h.db });
    await expect(
      other.layer.refunds.record(refund(lineId, 0)),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("recordMany: array checks first, then inputs in order, paths without an index", async () => {
    const h = setup();
    const { lineId } = await sellOne(h, 9);
    const many = (n: number) =>
      Array.from({ length: n }, () => refund(lineId, 1));
    for (const inputs of [[], many(101)]) {
      const issues = await refusal(h, () => h.layer.refunds.recordMany(inputs));
      expect(issues).toEqual([
        { path: [], message: "give between 1 and 100 refunds" },
      ]);
    }
    const id = randomUUID();
    const dup = await refusal(h, () =>
      h.layer.refunds.recordMany([
        refund(lineId, 1, { id }),
        refund(lineId, 1, { id, reason: "" }),
      ]),
    );
    expect(dup).toEqual([
      { path: ["refunds"], message: "duplicate refund id" },
    ]);
    const second = await refusal(h, () =>
      h.layer.refunds.recordMany([
        refund(lineId, 1),
        refund(lineId, 1, { reason: "" }),
        refund(lineId, 0),
      ]),
    );
    expect(second).toEqual([
      { path: ["reason"], message: "reason must not be blank" },
    ]);
    // 100 inputs are accepted
    await expect(
      h.layer.refunds.recordMany(
        Array.from({ length: 100 }, () => refund(lineId, 0 + 1)),
      ),
    ).rejects.toMatchObject({ issues: [QTY] }); // 100 > 9 sold: refused by the bound
  });

  it("the owner guard throws DifferentUserError and writes nothing", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const other = makeHarness({ userId: USER_B, db: h.db });
    const before = h.db.snapshot();
    await expect(
      other.layer.refunds.record(refund(lineId, 1)),
    ).rejects.toBeInstanceOf(DifferentUserError);
    expect(h.db.snapshot()).toEqual(before);
  });
});

describe("refunds.record bound, idempotency and atomicity (#157)", () => {
  it("line of 5: 3 then 2 store, a further 1 throws", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    await h.layer.refunds.record(refund(lineId, 3));
    await h.layer.refunds.record(refund(lineId, 2));
    const issues = await refusal(h, () =>
      h.layer.refunds.record(refund(lineId, 1)),
    );
    expect(issues).toEqual([QTY]);
    expect(h.db.rows("refunds")).toHaveLength(2);
  });

  it("6 stores nothing; 3 then 3 keeps the first", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    expect(
      await refusal(h, () => h.layer.refunds.record(refund(lineId, 6))),
    ).toEqual([QTY]);
    expect(h.db.rows("refunds")).toHaveLength(0);
    await h.layer.refunds.record(refund(lineId, 3));
    expect(
      await refusal(h, () => h.layer.refunds.record(refund(lineId, 3))),
    ).toEqual([QTY]);
    expect(h.db.rows("refunds")).toHaveLength(1);
  });

  it("recordMany of 3 and 3 for one line stores neither; two lines at full quantity store two and queue two", async () => {
    const h = setup();
    const a = await sellOne(h);
    const b = await sellOne(h, 2);
    expect(
      await refusal(h, () =>
        h.layer.refunds.recordMany([refund(a.lineId, 3), refund(a.lineId, 3)]),
      ),
    ).toEqual([QTY]);
    const before = await h.layer.pendingCount();
    const ids = await h.layer.refunds.recordMany([
      refund(a.lineId, 5),
      refund(b.lineId, 2),
    ]);
    expect(ids).toHaveLength(2);
    expect(h.db.rows("refunds").map((r) => r.id)).toEqual(ids);
    expect(await h.layer.pendingCount()).toBe(before + 2);
    expect(
      h.db.rows("ps_crud").filter((r) => r.tbl === "refunds"),
    ).toHaveLength(2);
  });

  it("the same line twice in one call adds up, and a later throw rolls back the earlier rows", async () => {
    const h = setup();
    const a = await sellOne(h, 4);
    const b = await sellOne(h, 1);
    const ids = await h.layer.refunds.recordMany([
      refund(a.lineId, 1),
      refund(a.lineId, 3),
    ]);
    expect(ids).toHaveLength(2);
    const issues = await refusal(h, () =>
      h.layer.refunds.recordMany([refund(b.lineId, 1), refund(a.lineId, 1)]),
    );
    expect(issues).toEqual([QTY]);
  });

  it("an unknown line, or a line of another cashier, is refused", async () => {
    const h = setup();
    await sellOne(h); // the owner row is stored by the first write
    const issues = await refusal(h, () =>
      h.layer.refunds.record(refund(randomUUID(), 1)),
    );
    expect(issues).toEqual([
      { path: ["saleLineId"], message: "sale line not found on this phone" },
    ]);
    const { lineId } = await sellOne(h);
    h.db.applyServerRows("sales", [
      {
        id: randomUUID(),
        cashier_id: USER_B,
        shift_id: randomUUID(),
        device_time: "2026-11-14T10:00:00.000Z",
        payment_method: "cash",
      },
    ]);
    await h.db.execute("UPDATE sales SET cashier_id = ?", [USER_B]);
    expect(
      await refusal(h, () => h.layer.refunds.record(refund(lineId, 1))),
    ).toEqual([
      { path: ["saleLineId"], message: "sale line not found on this phone" },
    ]);
  });

  it("a line of 9007199254740991 and a refund of 9007199254740991 is stored", async () => {
    const h = setup();
    const lineId = randomUUID();
    await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [
        { id: lineId, itemId: h.milk, quantity: MAX, chargedUnitPrice: 0 },
      ],
    });
    const id = await h.layer.refunds.record(refund(lineId, MAX));
    expect((await h.layer.refunds.get(id))?.quantity).toBe(MAX);
    expect(
      await refusal(h, () => h.layer.refunds.record(refund(lineId, 1))),
    ).toEqual([QTY]);
  });

  it("does not check the shift or the refund method against the sale", async () => {
    const h = setup();
    const { lineId } = await sellOne(h, 5, { shiftId: randomUUID() });
    const id = await h.layer.refunds.record(
      refund(lineId, 1, { refundMethod: "card" }),
    );
    expect(await h.layer.refunds.get(id)).toMatchObject({
      refundMethod: "card",
    });
  });

  it("stores the signed-in user as cashier and the given device time", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const id = randomUUID();
    await h.layer.refunds.record(
      refund(lineId, 1, { id, deviceTime: "2026-11-14T11:00:00.000Z" }),
    );
    expect(h.db.rows("refunds")[0]).toMatchObject({
      id,
      sale_line_id: lineId,
      quantity: 1,
      reason: "damaged",
      refund_method: "cash",
      cashier_id: USER_A,
      device_time: "2026-11-14T11:00:00.000Z",
    });
  });

  it("calling twice with the same input is one row, one queue entry, the same id", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const input = refund(lineId, 2, { id: randomUUID() });
    const first = await h.layer.refunds.record(input);
    const pending = await h.layer.pendingCount();
    const once = h.db.snapshot();
    expect(await h.layer.refunds.record(input)).toBe(first);
    expect(
      await h.layer.refunds.record({
        ...input,
        quantity: 1,
        reason: "other",
        refundMethod: "card",
      }),
    ).toBe(first);
    expect(h.db.snapshot()).toEqual(once);
    expect(await h.layer.pendingCount()).toBe(pending);
    expect(h.db.rows("refunds")).toHaveLength(1);
    expect(
      h.db.rows("ps_crud").filter((r) => r.tbl === "refunds"),
    ).toHaveLength(1);
  });

  it("after the upload an empty queue stays empty on a repeat", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const input = refund(lineId, 2, { id: randomUUID() });
    await h.layer.refunds.record(input);
    await h.layer.connector.uploadData(h.db);
    expect(await h.layer.pendingCount()).toBe(0);
    await h.layer.refunds.record(input);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("Promise.all: two refunds of 3 on a line of 5, exactly one stores", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const results = await Promise.allSettled([
      h.layer.refunds.record(refund(lineId, 3)),
      h.layer.refunds.record(refund(lineId, 3)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = results.find((r) => r.status === "rejected") as
      PromiseRejectedResult | undefined;
    expect((rejected?.reason as ValidationError).issues).toEqual([QTY]);
    expect(h.db.rows("refunds")).toHaveLength(1);
  });

  it("Promise.all with the same refund id: both resolve, one row, one PUT", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    const input = refund(lineId, 3, { id: randomUUID() });
    const ids = await Promise.all([
      h.layer.refunds.record(input),
      h.layer.refunds.record(input),
    ]);
    expect(ids).toEqual([input.id, input.id]);
    expect(h.db.rows("refunds")).toHaveLength(1);
    expect(
      h.db.rows("ps_crud").filter((r) => r.tbl === "refunds"),
    ).toHaveLength(1);
  });

  it("two recordMany voiding the same two lines: one stores two rows, the other leaves nothing", async () => {
    const h = setup();
    const a = await sellOne(h, 3);
    const b = await sellOne(h, 2);
    const void_ = () =>
      h.layer.refunds.recordMany([refund(a.lineId, 3), refund(b.lineId, 2)]);
    const before = await h.layer.pendingCount();
    const results = await Promise.allSettled([void_(), void_()]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = results.find((r) => r.status === "rejected") as
      PromiseRejectedResult | undefined;
    expect((rejected?.reason as ValidationError).issues).toEqual([QTY]);
    expect(h.db.rows("refunds")).toHaveLength(2);
    expect(await h.layer.pendingCount()).toBe(before + 2);
  });

  it("works online as well (status connected)", async () => {
    const h = setup({ offline: false });
    h.db.setStatus({ connected: true, lastSyncedAt: new Date() });
    const { lineId } = await sellOne(h);
    await h.layer.refunds.record(refund(lineId, 5));
    await h.layer.connector.uploadData(h.db);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.db.rows("refunds")).toHaveLength(1);
  });

  it("a synced refund with a text quantity counts toward the bound", async () => {
    const h = setup();
    const { lineId } = await sellOne(h);
    h.db.applyServerRows("refunds", [
      {
        id: randomUUID(),
        sale_line_id: lineId,
        quantity: "4",
        reason: "x",
        refund_method: "cash",
        cashier_id: USER_A,
        device_time: "2026-11-14 10:00:00+00",
      },
    ]);
    expect(
      await refusal(h, () => h.layer.refunds.record(refund(lineId, 2))),
    ).toEqual([QTY]);
    await h.layer.refunds.record(refund(lineId, 1));
  });
});

describe("sales.watchForShift (#157)", () => {
  it("lists rows with exact keys, line count, BigInt total and ignores refunds", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const saleId = await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [
        { itemId: h.milk, quantity: 3, chargedUnitPrice: 1250 },
        { itemId: h.rice, quantity: 1, chargedUnitPrice: 5 },
      ],
    });
    const w = watchList(h, shiftId);
    await settle();
    expect(w.last()).toEqual([
      {
        id: saleId,
        deviceTime: "2026-11-14T10:00:00.000Z",
        paymentMethod: "cash",
        lineCount: 2,
        totalPesewas: 3755,
      },
    ]);
    expect(Object.keys(w.last()![0]!).sort()).toEqual([
      "deviceTime",
      "id",
      "lineCount",
      "paymentMethod",
      "totalPesewas",
    ]);
    const lines = h.db.rows("sale_lines");
    await h.layer.refunds.record(refund(String(lines[0]!.id), 3));
    await settle();
    expect(w.last()![0]!.totalPesewas).toBe(3755);
    w.stop();
  });

  it("totalPesewas is null above 9007199254740991 and 0 for a sale without lines", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const sale = (n: number) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      cashier_id: USER_A,
      shift_id: shiftId,
      device_time: `2026-11-14T10:0${n}:00.000Z`,
    });
    h.db.applyServerRows("sales", [
      { ...sale(1), payment_method: "cash" },
      { ...sale(2), payment_method: "cash" },
      { ...sale(3), payment_method: "cash" },
    ]);
    h.db.applyServerRows("sale_lines", [
      {
        id: randomUUID(),
        sale_id: sale(2).id,
        item_id: h.milk,
        quantity: "3",
        charged_unit_price: "3002399751580330",
      },
      {
        id: randomUUID(),
        sale_id: sale(3).id,
        item_id: h.milk,
        quantity: "3",
        charged_unit_price: "3002399751580331",
      },
    ]);
    const w = watchList(h, shiftId);
    await settle();
    const by = Object.fromEntries(w.last()!.map((r) => [r.id, r]));
    expect(by[sale(1).id]).toMatchObject({ lineCount: 0, totalPesewas: 0 });
    expect(by[sale(2).id]).toMatchObject({
      lineCount: 1,
      totalPesewas: 9007199254740990,
    });
    expect(by[sale(3).id]).toMatchObject({ lineCount: 1, totalPesewas: null });
    w.stop();
  });

  it("filters by shift and cashier; unknown and non-UUID shifts give []", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const mine = await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    h.db.applyServerRows("sales", [
      {
        id: randomUUID(),
        cashier_id: USER_B,
        shift_id: shiftId,
        device_time: "2026-11-14T10:00:00.000Z",
        payment_method: "cash",
      },
    ]);
    const w = watchList(h, shiftId);
    const none = watchList(h, "nope");
    await settle();
    expect(w.last()!.map((r) => r.id)).toEqual([mine]);
    expect(none.last()).toEqual([]);
    w.stop();
    none.stop();
  });

  it("orders newest first by time order across formats, ties by id", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const row = (n: number, device_time: string) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      cashier_id: USER_A,
      shift_id: shiftId,
      device_time,
      payment_method: "cash",
    });
    h.db.applyServerRows("sales", [
      row(1, "2026-11-14T10:05:00.000Z"),
      row(2, "2026-11-14 10:06:00+00"),
      row(4, "2026-11-14T10:01:00.100Z"),
      row(3, "2026-11-14 10:01:00+00"),
    ]);
    const w = watchList(h, shiftId);
    await settle();
    expect(w.last()!.map((r) => r.id.slice(-1))).toEqual(["2", "1", "3", "4"]);
    expect(w.last()![0]!.deviceTime).toBe("2026-11-14 10:06:00+00");
    w.stop();
  });

  it("never shows a sale without the lines of its transaction", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const w = watchList(h, shiftId);
    await settle();
    await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [
        { itemId: h.milk, quantity: 1, chargedUnitPrice: 1 },
        { itemId: h.rice, quantity: 1, chargedUnitPrice: 2 },
      ],
    });
    await settle();
    const seen = w.calls.flat();
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) expect(r.lineCount).toBe(2);
    w.stop();
  });

  it("errors go to onError and keep the previous value; onError is optional", async () => {
    const h = setup();
    const shiftId = randomUUID();
    await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    const w = watchList(h, shiftId);
    await settle();
    const before = w.calls.length;
    h.db.emitWatchError(new Error("boom"));
    expect(w.errors.map((e) => e.message)).toEqual(["boom"]);
    expect(w.calls).toHaveLength(before);
    // a row that cannot be mapped
    h.db.applyServerRows("sale_lines", [
      {
        id: randomUUID(),
        sale_id: h.db.rows("sales")[0]!.id,
        item_id: h.milk,
        quantity: "1.5",
        charged_unit_price: 1,
      },
    ]);
    const bad = await h.db.getAll("SELECT quantity FROM sale_lines");
    expect(bad.length).toBe(2);
    expect(w.errors.length).toBeGreaterThanOrEqual(1);
    expect(w.last()![0]!.lineCount).toBe(1);
    const quiet = h.layer.sales.watchForShift(shiftId, () => undefined);
    h.db.emitWatchError(new Error("x"));
    quiet();
    w.stop();
  });

  it("unsubscribe stops delivery and the watcher; failWatch rethrows and leaves none", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const w = watchList(h, shiftId);
    expect(h.db.liveWatcherCount).toBe(1);
    w.stop();
    expect(h.db.liveWatcherCount).toBe(0);
    await settle();
    expect(w.calls).toEqual([]);
    await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    expect(w.calls).toEqual([]);
    h.db.failWatch = new Error("no watch");
    expect(() => h.layer.sales.watchForShift(shiftId, () => undefined)).toThrow(
      "no watch",
    );
    expect(() => h.layer.sales.watchDetail(shiftId, () => undefined)).toThrow(
      "no watch",
    );
    expect(h.db.liveWatcherCount).toBe(0);
  });

  it("sign-out gives []", async () => {
    const h = setup();
    const shiftId = randomUUID();
    await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    await h.layer.refunds.record(
      refund(String(h.db.rows("sale_lines")[0]!.id), 1),
    );
    const w = watchList(h, shiftId);
    await settle();
    expect(w.last()).toHaveLength(1);
    await h.layer.clearLocalData({ discardPending: true });
    expect(w.last()).toEqual([]);
    w.stop();
  });
});

describe("sales.watchDetail (#157)", () => {
  it("returns null for an unknown, non-UUID or foreign sale and after sign-out", async () => {
    const h = setup();
    const { saleId } = await sellOne(h);
    const a = watchDetail(h, randomUUID());
    const b = watchDetail(h, "nope");
    const c = watchDetail(h, saleId);
    await settle();
    expect(a.last()).toBeNull();
    expect(b.last()).toBeNull();
    expect(c.last()?.id).toBe(saleId);
    await h.db.execute("UPDATE sales SET cashier_id = ?", [USER_B]);
    expect(c.last()).toBeNull();
    await h.db.execute("UPDATE sales SET cashier_id = ?", [USER_A]);
    expect(c.last()?.id).toBe(saleId);
    await h.layer.clearLocalData({ discardPending: true });
    expect(c.last()).toBeNull();
    [a, b, c].forEach((w) => w.stop());
  });

  it("has exact keys, lines in insertion order, refunds in time order and no cost data", async () => {
    const h = setup();
    const shiftId = randomUUID();
    const l1 = randomUUID();
    const l2 = randomUUID();
    const saleId = await h.layer.sales.record({
      shiftId,
      paymentMethod: "mobile_money",
      paymentReference: "MM-1",
      lines: [
        { id: l1, itemId: h.milk, quantity: 5, chargedUnitPrice: 100 },
        { id: l2, itemId: h.rice, quantity: 2, chargedUnitPrice: 7 },
      ],
    });
    const r1 = randomUUID();
    const r2 = randomUUID();
    await h.layer.refunds.record(
      refund(l1, 2, { id: r2, deviceTime: "2026-11-14T10:30:00.000Z" }),
    );
    await h.layer.refunds.record(
      refund(l1, 1, {
        id: r1,
        deviceTime: "2026-11-14T10:20:00Z",
        reason: "late",
        refundMethod: "card",
      }),
    );
    const w = watchDetail(h, saleId);
    await settle();
    const d = w.last()!;
    expect(Object.keys(d).sort()).toEqual([
      "deviceTime",
      "id",
      "lines",
      "paymentMethod",
      "shiftId",
    ]);
    expect(d.shiftId).toBe(shiftId);
    expect(d.lines.map((l) => l.id)).toEqual([l1, l2]);
    expect(Object.keys(d.lines[0]!).sort()).toEqual([
      "chargedUnitPrice",
      "id",
      "itemId",
      "itemName",
      "quantity",
      "refundableQuantity",
      "refundedQuantity",
      "refunds",
      "unit",
    ]);
    expect(d.lines[0]).toMatchObject({
      itemName: "Milk tin",
      unit: "400g tin",
      quantity: 5,
      chargedUnitPrice: 100,
      refundedQuantity: 3,
      refundableQuantity: 2,
    });
    expect(d.lines[1]).toMatchObject({
      refundedQuantity: 0,
      refundableQuantity: 2,
      refunds: [],
    });
    expect(d.lines[0]!.refunds.map((r) => r.id)).toEqual([r1, r2]);
    expect(Object.keys(d.lines[0]!.refunds[0]!).sort()).toEqual([
      "deviceTime",
      "id",
      "quantity",
      "reason",
      "refundMethod",
    ]);
    expect(d.lines[0]!.refunds[0]).toEqual({
      id: r1,
      quantity: 1,
      reason: "late",
      refundMethod: "card",
      deviceTime: "2026-11-14T10:20:00Z",
    });
    w.stop();
  });

  it("refunded 0/5, 3+2 -> 5/0, 3 -> 3/2, text quantities count, foreign refund ignored, never below 0", async () => {
    const h = setup();
    const { saleId, lineId } = await sellOne(h);
    const w = watchDetail(h, saleId);
    await settle();
    const nums = () => {
      const l = w.last()!.lines[0]!;
      return [l.refundedQuantity, l.refundableQuantity];
    };
    expect(nums()).toEqual([0, 5]);
    await h.layer.refunds.record(refund(lineId, 3));
    expect(nums()).toEqual([3, 2]);
    await h.layer.refunds.record(refund(lineId, 2));
    expect(nums()).toEqual([5, 0]);
    const put = (quantity: unknown, line: string): Row => ({
      id: randomUUID(),
      sale_line_id: line,
      quantity,
      reason: "x",
      refund_method: "cash",
      cashier_id: USER_A,
      device_time: "2026-11-14 10:00:00+00",
    });
    h.db.applyServerRows("refunds", [put("2", randomUUID())]);
    expect(nums()).toEqual([5, 0]);
    h.db.applyServerRows("refunds", [put("2", lineId)]);
    expect(nums()).toEqual([7, 0]);
    w.stop();

    const h2 = setup();
    const s2 = await sellOne(h2);
    h2.db.applyServerRows("refunds", [put("2", s2.lineId)]);
    const w2 = watchDetail(h2, s2.saleId);
    await settle();
    expect(w2.last()!.lines[0]).toMatchObject({
      refundedQuantity: 2,
      refundableQuantity: 3,
    });
    w2.stop();
  });

  it("updates after refunds.record, a sale without lines gives lines [], an item rename updates itemName, an unsynced item gives null", async () => {
    const h = setup();
    const { saleId, lineId } = await sellOne(h);
    const w = watchDetail(h, saleId);
    await settle();
    const n = w.calls.length;
    await h.layer.refunds.record(refund(lineId, 5));
    expect(w.calls.length).toBeGreaterThan(n);
    expect(w.last()!.lines[0]).toMatchObject({
      refundedQuantity: 5,
      refundableQuantity: 0,
    });
    h.db.applyServerRows("items", [
      { id: h.milk, name: "Milk big", barcode: "111", unit: "1kg", active: 1 },
    ]);
    expect(w.last()!.lines[0]).toMatchObject({
      itemName: "Milk big",
      unit: "1kg",
    });
    h.db.removeServerRows("items", [h.milk]);
    expect(w.last()!.lines[0]).toMatchObject({ itemName: null, unit: null });
    w.stop();

    const empty = randomUUID();
    h.db.applyServerRows("sales", [
      {
        id: empty,
        cashier_id: USER_A,
        shift_id: randomUUID(),
        device_time: "2026-11-14T10:00:00.000Z",
        payment_method: "cash",
      },
    ]);
    const w2 = watchDetail(h, empty);
    await settle();
    expect(w2.last()).toMatchObject({ id: empty, lines: [] });
    w2.stop();
  });

  it("errors go to onError and the previous value stays; unsubscribe leaves no watcher", async () => {
    const h = setup();
    const { saleId } = await sellOne(h);
    const w = watchDetail(h, saleId);
    await settle();
    const before = w.calls.length;
    h.db.emitWatchError(new Error("boom"));
    expect(w.errors).toHaveLength(1);
    expect(w.calls).toHaveLength(before);
    w.stop();
    expect(h.db.liveWatcherCount).toBe(0);
    h.db.emitWatchError(new Error("late"));
    expect(w.errors).toHaveLength(1);
  });
});
