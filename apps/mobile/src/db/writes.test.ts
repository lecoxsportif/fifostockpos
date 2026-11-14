import { randomUUID } from "node:crypto";
import { createDataLayer } from "./data-layer";
import { ValidationError } from "./errors";
import { FakeDatabase } from "./testing/fake-database";
import {
  FakeSession,
  USER_A,
  USER_B,
  UUID_V4,
  makeHarness,
  seedItems,
} from "./testing/harness";

describe("offline writes and reads [B]", () => {
  it("B1: a sale with two lines is one transaction, read back at once, pending 3", async () => {
    const { db, layer } = makeHarness();
    const { milk, rice } = seedItems(db);
    const shiftId = randomUUID();

    const saleId = await layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [
        { itemId: milk, quantity: 2, chargedUnitPrice: 56000 },
        { itemId: rice, quantity: 1, chargedUnitPrice: 12050 },
      ],
    });

    const sale = await layer.sales.get(saleId);
    expect(sale?.lines).toHaveLength(2);
    expect(sale?.lines.map((l) => [l.quantity, l.chargedUnitPrice])).toEqual([
      [2, 56000],
      [1, 12050],
    ]);
    expect(sale?.lines[0]?.item?.name).toBe("Milk tin");
    expect(typeof sale?.lines[0]?.quantity).toBe("number");
    expect(await layer.pendingCount()).toBe(3);

    // one write transaction: sale first, then the lines, all with the same transaction
    const queue = db.rows("ps_crud");
    expect(queue.map((r) => [r.op, r.tbl])).toEqual([
      ["PUT", "sales"],
      ["PUT", "sale_lines"],
      ["PUT", "sale_lines"],
    ]);
    expect(new Set(queue.map((r) => r.tx_id)).size).toBe(1);
  });

  it("B2: opening a shift with a float of 0 is allowed and readable at once", async () => {
    const { layer } = makeHarness();
    const id = await layer.shifts.open({ openingFloat: 0 });
    const shift = await layer.shifts.get(id);
    expect(shift).toMatchObject({ id, openingFloat: 0, closedAt: null });
    expect(shift?.countedCash).toBeNull();
    expect((await layer.shifts.current())?.id).toBe(id);
    expect(await layer.pendingCount()).toBe(1);
  });

  it("B3: closing a shift records the times and counted cash (0 allowed) and queues exactly one PATCH", async () => {
    const { db, layer } = makeHarness();
    const id = await layer.shifts.open({ openingFloat: 5000 });
    await layer.shifts.close({ shiftId: id, countedCash: 0 });

    const shift = await layer.shifts.get(id);
    expect(shift?.closedAt).not.toBeNull();
    expect(shift?.countedCash).toBe(0);
    expect(await layer.shifts.current()).toBeNull();

    const patches = db.rows("ps_crud").filter((r) => r.op === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]?.tbl).toBe("shifts");
    expect(Object.keys(JSON.parse(String(patches[0]?.data))).sort()).toEqual([
      "closed_at",
      "counted_cash",
    ]);
    expect(await layer.pendingCount()).toBe(2);
  });

  it("B4: a Buyer submission with a new item writes the item then the submission, pending 2", async () => {
    const { db, layer } = makeHarness({ userId: USER_B });
    const submissionId = await layer.submissions.record({
      mode: "melchior",
      newItem: { name: "Sardines", barcode: "999", unit: "125g tin" },
      quantity: 24,
      unitCost: 3200,
    });

    const submission = await layer.submissions.get(submissionId);
    const item = await layer.items.get(submission!.itemId);
    expect(item).toMatchObject({
      name: "Sardines",
      barcode: "999",
      active: true,
    });
    expect(submission).toMatchObject({
      quantity: 24,
      unitCost: 3200,
      buyerId: USER_B,
      status: "pending",
    });
    expect(db.rows("ps_crud").map((r) => r.tbl)).toEqual([
      "items",
      "purchase_submissions",
    ]);
    expect(new Set(db.rows("ps_crud").map((r) => r.tx_id)).size).toBe(1);
    expect(await layer.pendingCount()).toBe(2);
  });

  it("B5: every write returns the new id, a UUID v4, never shared (ids come from SQLite uuid())", async () => {
    const db = new FakeDatabase();
    const layer = createDataLayer({
      db,
      session: new FakeSession(USER_A),
      fetch: async () => {
        throw new Error("no network");
      },
      supabaseUrl: "http://x.test",
      supabaseAnonKey: "k",
      powersyncUrl: "http://p.test",
    });
    const { milk } = seedItems(db);
    const shiftId = await layer.shifts.open({ openingFloat: 0 });
    const saleA = await layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: milk, quantity: 1, chargedUnitPrice: 100 }],
    });
    const saleB = await layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: milk, quantity: 1, chargedUnitPrice: 100 }],
    });
    const lineId = (await layer.sales.get(saleA))!.lines[0]!.id;
    const refundId = await layer.refunds.record({
      saleLineId: lineId,
      quantity: 1,
      reason: "damaged",
      refundMethod: "cash",
    });
    const ids = [shiftId, saleA, saleB, refundId];
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("B7: a sale line whose item is not on the phone is returned with the item missing", async () => {
    const { layer } = makeHarness();
    const saleId = await layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "mobile_money",
      paymentReference: "MM-1",
      lines: [{ itemId: randomUUID(), quantity: 3, chargedUnitPrice: 700 }],
    });
    const sale = await layer.sales.get(saleId);
    expect(sale?.lines).toHaveLength(1);
    expect(sale?.lines[0]?.item).toBeNull();
    expect(sale?.lines[0]?.quantity).toBe(3);
    expect(sale?.paymentReference).toBe("MM-1");
  });

  it("B8: a synced price text '56000' reads as the number 56000, and null as null", async () => {
    const { db, layer } = makeHarness();
    const priced = randomUUID();
    const empty = randomUUID();
    db.applyServerRows("item_price_state", [
      { id: priced, current_price: "56000", stock_state: "ok" },
      { id: empty, current_price: null, stock_state: "out" },
    ]);
    const a = await layer.items.priceState(priced);
    expect(a?.currentPrice).toBe(56000);
    expect(typeof a?.currentPrice).toBe("number");
    expect((await layer.items.priceState(empty))?.currentPrice).toBeNull();
    // a text quantity and price on a synced line are numbers too
    const saleId = randomUUID();
    db.applyServerRows("sales", [
      {
        id: saleId,
        cashier_id: USER_A,
        shift_id: randomUUID(),
        device_time: "2026-11-14T09:00:00Z",
        payment_method: "cash",
        payment_reference: null,
        created_at: "2026-11-14T09:00:01Z",
      },
    ]);
    db.applyServerRows("sale_lines", [
      {
        id: randomUUID(),
        sale_id: saleId,
        item_id: randomUUID(),
        quantity: "4",
        charged_unit_price: "1250",
      },
    ]);
    const line = (await layer.sales.get(saleId))!.lines[0]!;
    expect([line.quantity, line.chargedUnitPrice]).toEqual([4, 1250]);
    expect(await layer.pendingCount()).toBe(0); // synced rows are not queued
  });

  it("B-refund: a refund is saved offline with refund_method and queued", async () => {
    const { layer } = makeHarness();
    const saleId = await layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: randomUUID(), quantity: 2, chargedUnitPrice: 500 }],
    });
    const lineId = (await layer.sales.get(saleId))!.lines[0]!.id;
    const id = await layer.refunds.record({
      saleLineId: lineId,
      quantity: 1,
      reason: " wrong item ",
      refundMethod: "cash",
    });
    expect(await layer.refunds.get(id)).toMatchObject({
      quantity: 1,
      reason: "wrong item",
      refundMethod: "cash",
    });
    expect(await layer.pendingCount()).toBe(3); // sale, its one line, the refund
  });
});

describe("validation [F]", () => {
  const goodSale = () => ({
    shiftId: randomUUID(),
    paymentMethod: "cash" as const,
    lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 100 }],
  });
  const line = (over: Record<string, unknown>) => ({
    ...goodSale().lines[0]!,
    ...over,
  });
  const submission = (over: Record<string, unknown>) =>
    ({
      mode: "melchior" as const,
      itemId: randomUUID(),
      quantity: 3,
      unitCost: 333,
      ...over,
    }) as Parameters<
      ReturnType<typeof makeHarness>["layer"]["submissions"]["record"]
    >[0];
  const makola = (over: Record<string, unknown>) =>
    submission({
      mode: "makola",
      quantity: 3,
      totalPaid: 1000,
      unitCost: 333,
      photoPath: `${USER_B}/photo.jpg`,
      ...over,
    });

  type Layer = ReturnType<typeof makeHarness>["layer"];
  const cases: [string, (layer: Layer, shiftId: string) => Promise<unknown>][] =
    [
      [
        "sale quantity 0",
        (l) =>
          l.sales.record({ ...goodSale(), lines: [line({ quantity: 0 })] }),
      ],
      [
        "sale quantity 1.5",
        (l) =>
          l.sales.record({ ...goodSale(), lines: [line({ quantity: 1.5 })] }),
      ],
      [
        "sale quantity -1",
        (l) =>
          l.sales.record({ ...goodSale(), lines: [line({ quantity: -1 })] }),
      ],
      [
        "price -1",
        (l) =>
          l.sales.record({
            ...goodSale(),
            lines: [line({ chargedUnitPrice: -1 })],
          }),
      ],
      [
        "price 1.5",
        (l) =>
          l.sales.record({
            ...goodSale(),
            lines: [line({ chargedUnitPrice: 1.5 })],
          }),
      ],
      [
        "payment method bitcoin",
        (l) =>
          l.sales.record({ ...goodSale(), paymentMethod: "bitcoin" as never }),
      ],
      [
        "non-UUID shift id on a sale",
        (l) => l.sales.record({ ...goodSale(), shiftId: "shift-1" }),
      ],
      [
        "non-UUID sale id",
        (l) => l.sales.record({ ...goodSale(), id: "sale-1" }),
      ],
      [
        "non-UUID line item id",
        (l) =>
          l.sales.record({ ...goodSale(), lines: [line({ itemId: "x" })] }),
      ],
      [
        "sale with no lines",
        (l) => l.sales.record({ ...goodSale(), lines: [] }),
      ],
      [
        "empty payment reference",
        (l) => l.sales.record({ ...goodSale(), paymentReference: "" }),
      ],
      [
        "sale without shiftId (#108)",
        (l) => l.sales.record({ ...goodSale(), shiftId: undefined as never }),
      ],
      ["opening float -1", (l) => l.shifts.open({ openingFloat: -1 })],
      ["opening float 1.5", (l) => l.shifts.open({ openingFloat: 1.5 })],
      [
        "non-UUID shift id on open",
        (l) => l.shifts.open({ id: "s", openingFloat: 0 }),
      ],
      [
        "counted cash -1",
        (l, shiftId) => l.shifts.close({ shiftId, countedCash: -1 }),
      ],
      [
        "counted cash 1.5",
        (l, shiftId) => l.shifts.close({ shiftId, countedCash: 1.5 }),
      ],
      [
        "close with a non-UUID shift id",
        (l) => l.shifts.close({ shiftId: "nope", countedCash: 0 }),
      ],
      [
        "close a shift that is not on the phone",
        (l) => l.shifts.close({ shiftId: randomUUID(), countedCash: 0 }),
      ],
      [
        "blank refund reason",
        (l) =>
          l.refunds.record({
            saleLineId: randomUUID(),
            quantity: 1,
            reason: "   ",
            refundMethod: "cash",
          }),
      ],
      [
        "refund quantity 0",
        (l) =>
          l.refunds.record({
            saleLineId: randomUUID(),
            quantity: 0,
            reason: "x",
            refundMethod: "cash",
          }),
      ],
      [
        "non-UUID refund line id",
        (l) =>
          l.refunds.record({
            saleLineId: "x",
            quantity: 1,
            reason: "x",
            refundMethod: "cash",
          }),
      ],
      [
        "refund method bitcoin",
        (l) =>
          l.refunds.record({
            saleLineId: randomUUID(),
            quantity: 1,
            reason: "x",
            refundMethod: "bitcoin" as never,
          }),
      ],
      [
        "submission quantity 0",
        (l) => l.submissions.record(submission({ quantity: 0 })),
      ],
      [
        "makola without totalPaid",
        (l) => l.submissions.record(makola({ totalPaid: undefined })),
      ],
      [
        "makola without photoPath",
        (l) => l.submissions.record(makola({ photoPath: undefined })),
      ],
      [
        "makola unitCost 334 (1000 pesewas for 3 units is 333)",
        (l) => l.submissions.record(makola({ unitCost: 334 })),
      ],
      [
        "GPS latitude only",
        (l) => l.submissions.record(submission({ gpsLatitude: 5.6 })),
      ],
      [
        "GPS longitude only",
        (l) => l.submissions.record(submission({ gpsLongitude: -0.2 })),
      ],
      [
        "latitude 91",
        (l) =>
          l.submissions.record(
            submission({ gpsLatitude: 91, gpsLongitude: 0 }),
          ),
      ],
      [
        "longitude 181",
        (l) =>
          l.submissions.record(
            submission({ gpsLatitude: 0, gpsLongitude: 181 }),
          ),
      ],
      [
        "new item with a blank name",
        (l) =>
          l.submissions.record(
            submission({
              itemId: undefined,
              newItem: { name: " ", unit: "tin" },
            }),
          ),
      ],
      [
        "new item with an empty barcode",
        (l) =>
          l.submissions.record(
            submission({
              itemId: undefined,
              newItem: { name: "A", barcode: "", unit: "tin" },
            }),
          ),
      ],
    ];

  it.each(cases)(
    "F1: %s throws ValidationError and writes nothing",
    async (_name, act) => {
      const { db, layer } = makeHarness();
      const shiftId = await layer.shifts.open({ openingFloat: 100 });
      const before = db.snapshot();
      await expect(act(layer, shiftId)).rejects.toBeInstanceOf(ValidationError);
      expect(db.snapshot()).toEqual(before);
    },
  );

  it("F1: a refused sale leaves no partial transaction and no owner row on a fresh database", async () => {
    const { db, layer } = makeHarness();
    const before = db.snapshot();
    await expect(
      layer.sales.record({ ...goodSale(), lines: [line({ quantity: 0 })] }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(db.snapshot()).toEqual(before);
    expect(await layer.pendingCount()).toBe(0);
  });

  it("F1: ValidationError carries the issues", async () => {
    const { layer } = makeHarness();
    const error = await layer.shifts
      .open({ openingFloat: -1 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).issues.length).toBeGreaterThan(0);
  });

  it("F2: a valid Melchior submission without GPS passes (the table allows it)", async () => {
    const { layer } = makeHarness({ userId: USER_B });
    const id = await layer.submissions.record(submission({}));
    const saved = await layer.submissions.get(id);
    expect(saved?.gpsLatitude).toBeNull();
    expect(saved?.gpsLongitude).toBeNull();
  });

  it("F2: a valid Makola submission passes with unitCost 333 for 1000 pesewas over 3 units", async () => {
    const { layer } = makeHarness({ userId: USER_B });
    const id = await layer.submissions.record(
      makola({ gpsLatitude: 5.6, gpsLongitude: -0.19 }),
    );
    expect(await layer.submissions.get(id)).toMatchObject({
      unitCost: 333,
      totalPaid: 1000,
      gpsLatitude: 5.6,
    });
  });
});
