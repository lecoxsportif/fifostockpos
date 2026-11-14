import { randomUUID } from "node:crypto";
import type { LoggedRequest } from "./testing/fake-server";
import {
  SUPABASE_URL,
  USER_A,
  USER_B,
  makeHarness,
  seedItems,
  seedPhotoUpload,
  settle,
} from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;

const twoLineSale = (h: Harness, items: { milk: string; rice: string }) =>
  h.layer.sales.record({
    shiftId: randomUUID(),
    paymentMethod: "cash",
    lines: [
      { itemId: items.milk, quantity: 2, chargedUnitPrice: 56000 },
      { itemId: items.rice, quantity: 1, chargedUnitPrice: 12050 },
    ],
  });

const upload = (h: Harness) => h.layer.connector.uploadData(h.db);
const keys = (r: LoggedRequest) => Object.keys(r.body).sort();

describe("upload order and success [C]", () => {
  it("C1: reconnecting uploads open shift, sale, 2 lines, refund, close shift in order; pending 0", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    const shiftId = await h.layer.shifts.open({ openingFloat: 5000 });
    const saleId = await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [
        { itemId: items.milk, quantity: 2, chargedUnitPrice: 56000 },
        { itemId: items.rice, quantity: 1, chargedUnitPrice: 12050 },
      ],
    });
    const lineId = (await h.layer.sales.get(saleId))!.lines[0]!.id;
    await h.layer.refunds.record({
      saleLineId: lineId,
      quantity: 1,
      reason: "damaged",
      refundMethod: "cash",
    });
    await h.layer.shifts.close({ shiftId, countedCash: 61000 });
    expect(await h.layer.pendingCount()).toBe(6);

    await upload(h);

    expect(h.server.labels()).toEqual([
      "POST shifts",
      "POST sales",
      "POST sale_lines",
      "POST sale_lines",
      "POST refunds",
      "POST rpc/close_shift",
    ]);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.server.rowsOf("sale_lines")).toHaveLength(2);
  });

  it("C2/C3: request shape per table; a shift insert has no on_conflict and no resolution", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    const shiftId = await h.layer.shifts.open({ openingFloat: 0 });
    const saleId = await h.layer.sales.record({
      shiftId,
      paymentMethod: "mobile_money",
      paymentReference: "MM-77",
      lines: [{ itemId: items.milk, quantity: 2, chargedUnitPrice: 56000 }],
    });
    const lineId = (await h.layer.sales.get(saleId))!.lines[0]!.id;
    await h.layer.refunds.record({
      saleLineId: lineId,
      quantity: 1,
      reason: "damaged",
      refundMethod: "cash",
    });
    await h.layer.shifts.close({ shiftId, countedCash: 0 });
    await upload(h);

    const by = (label: string) =>
      h.server.requests.find((r) => r.label === label)!;
    const shift = by("POST shifts");
    expect(shift.url).toBe(`${SUPABASE_URL}/rest/v1/shifts`);
    expect(shift.query.size).toBe(0);
    expect(shift.headers.Prefer).toBe("return=minimal");
    expect(shift.headers.Prefer).not.toContain("resolution");
    expect(keys(shift)).toEqual(["id", "opened_at", "opening_float"]);
    expect(shift.body.opening_float).toBe(0);

    const dup = "resolution=ignore-duplicates,return=minimal";
    for (const table of ["sales", "sale_lines", "refunds"]) {
      const r = by(`POST ${table}`);
      expect(r.url).toBe(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=id`);
      expect(r.headers.Prefer).toBe(dup);
    }
    expect(keys(by("POST sales"))).toEqual([
      "cashier_id",
      "device_time",
      "id",
      "payment_method",
      "payment_reference",
      "shift_id",
    ]);
    expect(by("POST sales").body).toMatchObject({
      cashier_id: USER_A,
      payment_reference: "MM-77",
    });
    expect(keys(by("POST sale_lines"))).toEqual([
      "charged_unit_price",
      "id",
      "item_id",
      "quantity",
      "sale_id",
    ]);
    expect(by("POST sale_lines").body).toMatchObject({
      quantity: 2,
      charged_unit_price: 56000,
    });
    expect(keys(by("POST refunds"))).toEqual([
      "cashier_id",
      "device_time",
      "id",
      "quantity",
      "reason",
      "refund_method",
      "sale_line_id",
    ]);

    const close = by("POST rpc/close_shift");
    expect(close.url).toBe(`${SUPABASE_URL}/rest/v1/rpc/close_shift`);
    expect(close.body).toEqual({ shift_id: shiftId, counted_cash: 0 });

    for (const r of h.server.requests) {
      expect(r.headers.apikey).toBe("anon-key");
      expect(r.headers.Authorization).toBe("Bearer token-1");
      expect(r.headers["Content-Type"]).toBe("application/json");
    }
  });

  it("C2: submissions carry only the allowed columns and never status", async () => {
    const h = makeHarness({ userId: USER_B });
    await h.layer.submissions.record({
      mode: "melchior",
      itemId: randomUUID(),
      quantity: 5,
      unitCost: 1000,
      gpsLatitude: 5.6,
      gpsLongitude: -0.19,
    });
    const makolaId = await h.layer.submissions.record({
      mode: "makola",
      itemId: randomUUID(),
      quantity: 3,
      totalPaid: 1000,
      unitCost: 333,
      photoPath: `${USER_B}/abc.jpg`,
    });
    // The gate lets a Makola submission through only once its photo is uploaded.
    seedPhotoUpload(h.db, { id: makolaId, storagePath: `${USER_B}/abc.jpg` });
    await upload(h);
    const [melchior, makola] = h.server.requests;
    expect(melchior!.url).toBe(
      `${SUPABASE_URL}/rest/v1/purchase_submissions?on_conflict=id`,
    );
    expect(keys(melchior!)).toEqual([
      "buyer_id",
      "captured_at",
      "gps_latitude",
      "gps_longitude",
      "id",
      "item_id",
      "mode",
      "quantity",
      "unit_cost",
    ]);
    expect(keys(makola!)).toEqual([
      "buyer_id",
      "captured_at",
      "id",
      "item_id",
      "mode",
      "photo_path",
      "quantity",
      "total_paid",
      "unit_cost",
    ]);
    for (const r of [melchior!, makola!]) {
      expect(r.body).not.toHaveProperty("status");
      expect(r.body).not.toHaveProperty("rejection_reason");
      expect(r.body).not.toHaveProperty("created_at");
      expect(r.body.buyer_id).toBe(USER_B);
    }
  });

  it("C4: a Buyer item upload carries created_by, active true, thresholds 0", async () => {
    const h = makeHarness({ userId: USER_B });
    await h.layer.submissions.record({
      mode: "melchior",
      newItem: { name: "Sardines", barcode: "999", unit: "125g tin" },
      quantity: 24,
      unitCost: 3200,
    });
    await upload(h);
    expect(h.server.labels()).toEqual([
      "POST items",
      "POST purchase_submissions",
    ]);
    const item = h.server.requests[0]!;
    expect(item.url).toBe(`${SUPABASE_URL}/rest/v1/items?on_conflict=id`);
    expect(item.headers.Prefer).toBe(
      "resolution=ignore-duplicates,return=minimal",
    );
    expect(item.body).toEqual({
      id: expect.any(String),
      name: "Sardines",
      barcode: "999",
      unit: "125g tin",
      active: true,
      created_by: USER_B,
      reorder_threshold: 0,
      target_stock: 0,
    });
  });

  it("C5: active 1 or 0 is sent as true or false; a null reference or barcode is never sent as an empty string", async () => {
    const h = makeHarness({ userId: USER_B });
    await h.layer.connect(); // stores the owner
    const on = randomUUID();
    const off = randomUUID();
    await h.db.execute(
      "INSERT INTO items (id, name, unit, active) VALUES (?, 'On', 'u', 1)",
      [on],
    );
    await h.db.execute(
      "INSERT INTO items (id, name, unit, active) VALUES (?, 'Off', 'u', 0)",
      [off],
    );
    await upload(h);
    expect(h.server.requests.map((r) => r.body.active)).toEqual([true, false]);
    for (const r of h.server.requests) {
      expect(r.body).not.toHaveProperty("barcode"); // null is omitted
    }

    const h2 = makeHarness();
    await h2.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 1 }],
    });
    await upload(h2);
    const sale = h2.server.requests[0]!;
    expect(sale.body).not.toHaveProperty("payment_reference");
    expect(JSON.stringify(sale.body)).not.toContain('""');
  });

  it("C6: uploadData with an empty queue does nothing and does not call fetch", async () => {
    const h = makeHarness();
    await upload(h);
    expect(h.server.requests).toHaveLength(0);
  });
});

describe("retry and idempotency [D]", () => {
  const transient: [string, "throw" | { status: number; body?: unknown }][] = [
    ["a network error", "throw"],
    ["HTTP 503", { status: 503 }],
    ["HTTP 408", { status: 408 }],
    ["HTTP 429", { status: 429 }],
    ["HTTP 500 without a code", { status: 500, body: { message: "boom" } }],
    [
      "Postgres 40P01 (deadlock)",
      { status: 409, body: { code: "40P01", message: "deadlock detected" } },
    ],
    [
      "Postgres 40001 (serialization failure)",
      { status: 409, body: { code: "40001", message: "could not serialize" } },
    ],
    [
      "PostgREST PGRST002 (schema cache)",
      { status: 503, body: { code: "PGRST002", message: "retry" } },
    ],
    [
      "Postgres 55P03 mapped to 500",
      { status: 500, body: { code: "55P03", message: "lock" } },
    ],
    ["a body that is not JSON", { status: 502, body: undefined }],
  ];

  it.each(transient)(
    "D1: %s throws with nothing completed; the retry succeeds, nothing is lost",
    async (_n, failure) => {
      const h = makeHarness();
      const items = seedItems(h.db);
      await twoLineSale(h, items);
      h.server.failNext("POST sales", failure);

      await expect(upload(h)).rejects.toBeDefined();
      expect(await h.layer.pendingCount()).toBe(3);
      expect(await h.layer.failedUploads.list()).toEqual([]);

      await upload(h);
      expect(await h.layer.pendingCount()).toBe(0);
      expect(h.server.rowsOf("sales")).toHaveLength(1);
      expect(h.server.rowsOf("sale_lines")).toHaveLength(2);
    },
  );

  it("D1: a response that is not JSON is retried", async () => {
    const h = makeHarness();
    await twoLineSale(h, seedItems(h.db));
    h.server.failNext("POST sales", {
      status: 400,
      text: "<html>bad gateway</html>",
    });
    await expect(upload(h)).rejects.toBeDefined();
    expect(await h.layer.pendingCount()).toBe(3);
  });

  it("D1/B6: a retry never changes a record id: the server saw one id", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    const saleId = await twoLineSale(h, items);
    h.server.failNext("POST sales", { status: 503 });
    await expect(upload(h)).rejects.toBeDefined();
    await upload(h);
    const saleRequests = h.server.requests.filter(
      (r) => r.label === "POST sales",
    );
    expect(saleRequests).toHaveLength(2);
    expect(new Set(saleRequests.map((r) => r.body.id))).toEqual(
      new Set([saleId]),
    );
    expect(Object.keys(h.server.tables.sales!)).toEqual([saleId]);
  });

  it("D2: the same sale, line, refund and submission sent twice (lost response) end as one row each", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    const saleId = await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: items.milk, quantity: 1, chargedUnitPrice: 100 }],
    });
    const lineId = (await h.layer.sales.get(saleId))!.lines[0]!.id;
    await h.layer.refunds.record({
      saleLineId: lineId,
      quantity: 1,
      reason: "x",
      refundMethod: "cash",
    });
    await h.layer.submissions.record({
      mode: "melchior",
      itemId: items.rice,
      quantity: 1,
      unitCost: 5,
    });

    for (const label of [
      "POST sales",
      "POST sale_lines",
      "POST refunds",
      "POST purchase_submissions",
    ]) {
      h.server.failNext(label, "lost");
    }
    for (
      let attempt = 0;
      attempt < 5 && (await h.layer.pendingCount()) > 0;
      attempt++
    ) {
      await upload(h).catch(() => undefined);
    }
    expect(await h.layer.pendingCount()).toBe(0);
    for (const table of [
      "sales",
      "sale_lines",
      "refunds",
      "purchase_submissions",
    ]) {
      expect(h.server.rowsOf(table)).toHaveLength(1);
    }
    // each of the four was really re-sent (the sale also rides along with its line's retry)
    for (const label of [
      "POST sales",
      "POST sale_lines",
      "POST refunds",
      "POST purchase_submissions",
    ]) {
      expect(
        h.server.labels().filter((l) => l === label).length,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it("D2: a shift re-sent after a lost response gets 409 shifts_pkey, which counts as uploaded", async () => {
    const h = makeHarness();
    await h.layer.shifts.open({ openingFloat: 100 });
    h.server.failNext("POST shifts", "lost");
    await expect(upload(h)).rejects.toBeDefined();
    expect(await h.layer.pendingCount()).toBe(1);
    await upload(h);
    expect(h.server.requests.map((r) => r.label)).toEqual([
      "POST shifts",
      "POST shifts",
    ]);
    expect(h.server.rowsOf("shifts")).toHaveLength(1);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(await h.layer.failedUploads.list()).toEqual([]);
  });

  it("D3: a sale whose second line fails transiently is retried as a whole; one sale and 2 lines", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    const saleId = await twoLineSale(h, items);
    const second = (await h.layer.sales.get(saleId))!.lines[1]!.id;
    h.server.failNext(
      (r) => r.label === "POST sale_lines" && r.body.id === second,
      {
        status: 503,
      },
    );

    await expect(upload(h)).rejects.toBeDefined();
    expect(await h.layer.pendingCount()).toBe(3);
    await upload(h);

    expect(h.server.rowsOf("sales")).toHaveLength(1);
    expect(h.server.rowsOf("sale_lines")).toHaveLength(2);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("D4: a 401 refreshes the session once and resends; pending 0", async () => {
    const h = makeHarness();
    await twoLineSale(h, seedItems(h.db));
    h.session.token = "stale";
    h.session.tokenAfterRefresh = "token-1";
    await upload(h);
    expect(h.session.refreshCalls).toBe(1);
    expect(h.server.rowsOf("sale_lines")).toHaveLength(2);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.server.requests[0]!.headers.Authorization).toBe("Bearer stale");
    expect(h.server.requests[1]!.headers.Authorization).toBe("Bearer token-1");
  });

  it("D4: a 401 that persists after refresh throws, moves nothing aside and keeps the queue", async () => {
    const h = makeHarness();
    await twoLineSale(h, seedItems(h.db));
    h.session.token = "stale";
    h.session.tokenAfterRefresh = "still-bad";
    await expect(upload(h)).rejects.toBeDefined();
    expect(h.session.refreshCalls).toBe(1);
    expect(h.server.requests).toHaveLength(2);
    expect(await h.layer.failedUploads.list()).toEqual([]);
    expect(await h.layer.pendingCount()).toBe(3);
    expect(h.server.rowsOf("sales")).toHaveLength(0);
  });

  it("D4: PGRST301 in the body counts as an expired token too", async () => {
    const h = makeHarness();
    await twoLineSale(h, seedItems(h.db));
    h.server.failNext("POST sales", {
      status: 400,
      body: { code: "PGRST301", message: "JWT expired" },
    });
    await upload(h);
    expect(h.session.refreshCalls).toBe(1);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("D5: close_shift answered 55000 (already closed) is treated as uploaded and completes", async () => {
    const h = makeHarness();
    const shiftId = await h.layer.shifts.open({ openingFloat: 0 });
    await h.layer.shifts.close({ shiftId, countedCash: 100 });
    h.server.failNext("POST rpc/close_shift", "lost");
    await expect(upload(h)).rejects.toBeDefined();
    // the shift insert was completed; only the close is left
    expect(await h.layer.pendingCount()).toBe(1);
    await upload(h);
    expect(
      h.server.labels().filter((l) => l === "POST rpc/close_shift"),
    ).toHaveLength(2);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(await h.layer.failedUploads.list()).toEqual([]);
  });

  it("D6: while an earlier transaction fails transiently, later transactions are not uploaded", async () => {
    const h = makeHarness();
    const items = seedItems(h.db);
    await twoLineSale(h, items);
    await twoLineSale(h, items);
    h.server.failNext("POST sales", { status: 503 });
    await expect(upload(h)).rejects.toBeDefined();
    expect(h.server.labels()).toEqual(["POST sales"]);
    expect(await h.layer.pendingCount()).toBe(6);
  });
});

describe("permanent rejection [E]", () => {
  const rejections: [string, number, { code: string; message: string }][] = [
    [
      "23505 shifts_one_open_per_cashier",
      409,
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "shifts_one_open_per_cashier"',
      },
    ],
    [
      "23505 items_barcode_key",
      409,
      {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "items_barcode_key"',
      },
    ],
    [
      "23503",
      409,
      { code: "23503", message: "violates foreign key constraint" },
    ],
    ["23514", 400, { code: "23514", message: "violates check constraint" }],
    [
      "22P02",
      400,
      { code: "22P02", message: "invalid input syntax for type uuid" },
    ],
    [
      "42501 (HTTP 403)",
      403,
      { code: "42501", message: "new row violates row-level security policy" },
    ],
    ["P0001 (HTTP 400)", 400, { code: "P0001", message: "raised exception" }],
  ];

  it.each(rejections)(
    "E1: %s is recorded, completed, and a later transaction still uploads in the same run",
    async (name, status, body) => {
      const h = makeHarness({ userId: USER_B });
      // the rejected record sits in its own transaction, before a later sale
      let table: string;
      let recordId: string;
      if (name.includes("shifts_one_open")) {
        recordId = await h.layer.shifts.open({ openingFloat: 100 });
        table = "shifts";
      } else if (name.includes("items_barcode_key")) {
        recordId = await h.layer.submissions.record({
          mode: "melchior",
          newItem: { name: "Dup", barcode: "123", unit: "u" },
          quantity: 1,
          unitCost: 1,
        });
        table = "items";
      } else {
        recordId = await h.layer.sales.record({
          shiftId: randomUUID(),
          paymentMethod: "cash",
          lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 5 }],
        });
        table = "sales";
      }
      const laterSale = await h.layer.sales.record({
        shiftId: randomUUID(),
        paymentMethod: "cash",
        lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 7 }],
      });
      const pendingBefore = await h.layer.pendingCount();
      h.server.failNext(
        (r) => r.label === `POST ${table}` && r.body.id !== laterSale,
        { status, body },
      );

      await upload(h);

      const failed = await h.layer.failedUploads.list();
      const rejected = failed.find((f) => f.reason === "rejected")!;
      expect(rejected).toMatchObject({
        tableName: table,
        op: "PUT",
        errorCode: body.code,
        httpStatus: status,
        reason: "rejected",
      });
      if (table !== "items") expect(rejected.recordId).toBe(recordId);
      expect(typeof JSON.parse(rejected.payload)).toBe("object");
      expect(rejected.errorMessage).toContain(body.message.slice(0, 10));
      expect(await h.layer.pendingCount()).toBeLessThan(pendingBefore);
      expect(await h.layer.pendingCount()).toBe(0);
      expect(Object.keys(h.server.tables.sales ?? {})).toContain(laterSale);
    },
  );

  it("E2: when the second line is rejected, that line is rejected, later entries are skipped, the first line and sale are not re-sent", async () => {
    const h = makeHarness();
    const saleId = await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [1, 2, 3].map((q) => ({
        itemId: randomUUID(),
        quantity: q,
        chargedUnitPrice: 10,
      })),
    });
    const lines = (await h.layer.sales.get(saleId))!.lines;
    h.server.failNext(
      (r) => r.label === "POST sale_lines" && r.body.id === lines[1]!.id,
      {
        status: 409,
        body: { code: "23503", message: "violates foreign key constraint" },
      },
    );

    await upload(h);

    const failed = await h.layer.failedUploads.list();
    expect(failed.map((f) => [f.recordId, f.reason])).toEqual([
      [lines[1]!.id, "rejected"],
      [lines[2]!.id, "skipped"],
    ]);
    expect(failed[1]!.errorMessage).toBe(
      "not sent: an earlier record of the same transaction was rejected",
    );
    expect(h.server.labels()).toEqual([
      "POST sales",
      "POST sale_lines",
      "POST sale_lines",
    ]);
    expect(Object.keys(h.server.tables.sale_lines!)).toEqual([lines[0]!.id]);
    expect(await h.layer.pendingCount()).toBe(0);

    // E5: a rejected record is not retried
    h.server.requests.length = 0;
    await upload(h);
    expect(h.server.requests).toHaveLength(0);
    expect(await h.layer.failedUploads.list()).toHaveLength(2);
  });

  it("E3: DELETE, PATCH on sales, PATCH on shifts with another key, PUT on item_price_state are not_allowed and never sent", async () => {
    const h = makeHarness();
    await h.layer.connect(); // owner
    const sale = randomUUID();
    const shift = randomUUID();
    h.db.applyServerRows("sales", [
      {
        id: sale,
        cashier_id: USER_A,
        shift_id: shift,
        device_time: "t",
        payment_method: "cash",
        payment_reference: null,
        created_at: "t",
      },
    ]);
    h.db.applyServerRows("shifts", [
      {
        id: shift,
        opened_at: "t",
        opening_float: "100",
        closed_at: null,
        counted_cash: null,
        created_at: "t",
      },
    ]);
    await h.db.execute("DELETE FROM sales WHERE id = ?", [sale]);
    h.db.applyServerRows("sales", [
      {
        id: sale,
        cashier_id: USER_A,
        shift_id: shift,
        device_time: "t",
        payment_method: "cash",
        payment_reference: null,
        created_at: "t",
      },
    ]);
    await h.db.execute(
      "UPDATE sales SET payment_reference = 'x' WHERE id = ?",
      [sale],
    );
    await h.db.execute("UPDATE shifts SET opening_float = 5 WHERE id = ?", [
      shift,
    ]);
    await h.db.execute(
      "INSERT INTO item_price_state (id, current_price, stock_state) VALUES (?, 1, 'ok')",
      [randomUUID()],
    );

    await upload(h);

    const failed = await h.layer.failedUploads.list();
    expect(failed.map((f) => [f.op, f.tableName, f.reason])).toEqual([
      ["DELETE", "sales", "not_allowed"],
      ["PATCH", "sales", "not_allowed"],
      ["PATCH", "shifts", "not_allowed"],
      ["PUT", "item_price_state", "not_allowed"],
    ]);
    expect(h.server.requests).toHaveLength(0);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("E3: a close shape with an extra key is not allowed, the exact close shape is", async () => {
    const h = makeHarness();
    await h.layer.connect();
    const shift = randomUUID();
    h.db.applyServerRows("shifts", [
      {
        id: shift,
        opened_at: "t",
        opening_float: 100,
        closed_at: null,
        counted_cash: null,
        created_at: "t",
      },
    ]);
    await h.db.execute(
      "UPDATE shifts SET counted_cash = 50, opening_float = 1 WHERE id = ?",
      [shift],
    );
    await upload(h);
    expect(h.server.requests).toHaveLength(0);
    expect((await h.layer.failedUploads.list())[0]).toMatchObject({
      reason: "not_allowed",
    });
  });

  it("E4: onUploadFailed gets the new rows once per rejection; watch follows additions and dismiss; dismiss removes only that row", async () => {
    const h = makeHarness();
    const heard: string[][] = [];
    h.layer.onUploadFailed((rows) => heard.push(rows.map((r) => r.recordId)));
    const watched: number[] = [];
    const stop = h.layer.failedUploads.watch((rows) =>
      watched.push(rows.length),
    );
    await settle();

    const a = await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 1 }],
    });
    const b = await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 1 }],
    });
    h.server.failNext(
      "POST sales",
      { status: 403, body: { code: "42501", message: "rls" } },
      2,
    );
    await upload(h);

    expect(heard).toHaveLength(2); // once per rejection
    expect(heard.map((rows) => rows[0])).toEqual([a, b]);
    expect(heard[0]).toHaveLength(2); // the sale and its skipped line
    await settle();
    expect(watched[0]).toBe(0);
    expect(watched[watched.length - 1]).toBe(4);

    const [first, ...rest] = await h.layer.failedUploads.list();
    await h.layer.failedUploads.dismiss(first!.id);
    const left = await h.layer.failedUploads.list();
    expect(left.map((r) => r.id)).toEqual(rest.map((r) => r.id));
    expect(watched[watched.length - 1]).toBe(3);
    stop();
    await h.layer.failedUploads.dismiss(rest[0]!.id);
    expect(watched[watched.length - 1]).toBe(3); // stopped listening
  });
});
