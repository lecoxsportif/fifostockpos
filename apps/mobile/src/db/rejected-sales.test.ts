import { randomUUID } from "node:crypto";
import type { SaleRejectionRow } from "./data-layer";
import type { FakeDatabase } from "./testing/fake-database";
import { USER_B, makeHarness, seedItems, settle } from "./testing/harness";

const SHIFT = randomUUID();

async function failed(
  db: FakeDatabase,
  table: string,
  recordId: string,
  reason: string,
  payload: string = "{}",
) {
  await db.execute(
    `INSERT INTO failed_uploads (id, table_name, record_id, op, payload, error_code, error_message, http_status, reason, failed_at)
     VALUES (?, ?, ?, 'PUT', ?, NULL, NULL, NULL, ?, '2026-11-14T10:00:00.000Z')`,
    [randomUUID(), table, recordId, payload, reason],
  );
}

async function setup() {
  const h = makeHarness();
  const { milk, rice } = seedItems(h.db);
  const sell = async (shiftId = SHIFT) => {
    const lineIds = [randomUUID(), randomUUID()];
    const id = await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [
        { id: lineIds[0], itemId: milk, quantity: 1, chargedUnitPrice: 100 },
        { id: lineIds[1], itemId: rice, quantity: 1, chargedUnitPrice: 50 },
      ],
    });
    return { id, lineIds };
  };
  const watch = () => {
    const calls: SaleRejectionRow[][] = [];
    const stop = h.layer.sales.watchRejectedForShift(SHIFT, (r) =>
      calls.push(r),
    );
    return { calls, stop, last: () => calls[calls.length - 1] };
  };
  return { ...h, sell, watch };
}

describe("sales.watchRejectedForShift and watchRejection (#153)", () => {
  it("a rejected sale with skipped lines is not_accepted; its lines add nothing", async () => {
    const t = await setup();
    const a = await t.sell();
    await failed(t.db, "sales", a.id, "rejected");
    for (const l of a.lineIds)
      await failed(
        t.db,
        "sale_lines",
        l,
        "skipped",
        JSON.stringify({ sale_id: a.id }),
      );
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([{ saleId: a.id, rejection: "not_accepted" }]);
    w.stop();
  });

  it("a skipped sales row alone is not_accepted too", async () => {
    const t = await setup();
    const a = await t.sell();
    await failed(t.db, "sales", a.id, "skipped");
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([{ saleId: a.id, rejection: "not_accepted" }]);
    w.stop();
  });

  it("only a rejected line makes it part_accepted", async () => {
    const t = await setup();
    const a = await t.sell();
    await failed(
      t.db,
      "sale_lines",
      a.lineIds[1]!,
      "rejected",
      JSON.stringify({ sale_id: a.id }),
    );
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([{ saleId: a.id, rejection: "part_accepted" }]);
    w.stop();
  });

  it("transient reasons and other tables never mark a sale", async () => {
    const t = await setup();
    const a = await t.sell();
    await failed(t.db, "sales", a.id, "photo_failed");
    await failed(
      t.db,
      "refunds",
      a.id,
      "rejected",
      JSON.stringify({ sale_id: a.id }),
    );
    await failed(
      t.db,
      "shifts",
      SHIFT,
      "rejected",
      JSON.stringify({ sale_id: a.id }),
    );
    await failed(t.db, "purchases", a.id, "rejected");
    await failed(t.db, "sale_lines", a.lineIds[0]!, "rejected", "not json");
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([]);
    w.stop();
  });

  it("another sale's rows, and another shift, are ignored", async () => {
    const t = await setup();
    const a = await t.sell();
    const b = await t.sell();
    const other = await t.sell(randomUUID());
    await failed(t.db, "sales", b.id, "rejected");
    await failed(t.db, "sales", other.id, "rejected");
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([{ saleId: b.id, rejection: "not_accepted" }]);
    const one: unknown[] = [];
    const stop = t.layer.sales.watchRejection(a.id, (r) => one.push(r));
    await settle();
    expect(one[one.length - 1]).toBeNull();
    stop();
    w.stop();
  });

  it("updates live when the connector moves rows aside, and counts two sales", async () => {
    const t = await setup();
    const a = await t.sell();
    const b = await t.sell();
    const w = t.watch();
    await settle();
    expect(w.last()).toEqual([]);
    await failed(t.db, "sales", a.id, "rejected");
    await failed(
      t.db,
      "sale_lines",
      b.lineIds[0]!,
      "rejected",
      JSON.stringify({ sale_id: b.id }),
    );
    await settle();
    expect(w.last()).toHaveLength(2);
    const one: unknown[] = [];
    const stop = t.layer.sales.watchRejection(b.id, (r) => one.push(r));
    await settle();
    expect(one[one.length - 1]).toBe("part_accepted");
    stop();
    w.stop();
  });

  it("the sale itself is unchanged and a different user sees nothing", async () => {
    const t = await setup();
    const a = await t.sell();
    const before = await t.layer.sales.get(a.id);
    await failed(t.db, "sales", a.id, "rejected");
    expect(await t.layer.sales.get(a.id)).toEqual(before);
    const { layer: other } = makeHarness({ userId: USER_B, db: t.db });
    const calls: SaleRejectionRow[][] = [];
    const stop = other.sales.watchRejectedForShift(SHIFT, (r) => calls.push(r));
    await settle();
    expect(calls[calls.length - 1]).toEqual([]);
    stop();
  });

  it("a failing watch reports the error", async () => {
    const t = await setup();
    t.db.failWatch = new Error("boom");
    expect(() => t.watch()).toThrow("boom");
  });
});
