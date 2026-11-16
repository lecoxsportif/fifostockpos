import { AdminApiError } from "../api";
import { depletedCountLine, parseBatches, parseStockItem } from "./rows";

const adj = {
  id: "11111111-1111-4111-8111-111111111111",
  quantity_change: -2,
  category: "damaged",
  reason: "dropped",
  adjusted_by: "5eed0000-0000-4000-8000-000000000001",
  created_at: "2026-11-16T14:05:00.123456+00:00",
};
const batch = {
  id: "b1",
  cost_price: 400,
  selling_price: 500,
  quantity_purchased: 10,
  quantity_remaining: 4,
  status: "active",
  approved_at: "2026-11-02T10:00:00+00:00",
  stock_adjustments: [adj],
};

const isBad = (body: unknown) => {
  try {
    parseBatches(typeof body === "string" ? body : JSON.stringify(body));
  } catch (e) {
    return e instanceof AdminApiError && e.kind === "bad_response";
  }
  return false;
};

describe("parseBatches", () => {
  it("accepts a well formed row, with and without approval or history", () => {
    const rows = parseBatches(
      JSON.stringify([
        batch,
        { ...batch, id: "b2", approved_at: null, stock_adjustments: [] },
      ]),
    );
    expect(rows[0]).toMatchObject({
      id: "b1",
      costPrice: 400,
      sellingPrice: 500,
      quantityPurchased: 10,
      quantityRemaining: 4,
      status: "active",
      approvedAt: "2026-11-02T10:00:00+00:00",
    });
    expect(rows[0]!.adjustments[0]).toMatchObject({
      quantityChange: -2,
      category: "damaged",
      adjustedBy: "5eed0000-0000-4000-8000-000000000001",
    });
    expect(rows[1]!.approvedAt).toBeNull();
    expect(parseBatches("[]")).toEqual([]);
  });

  it("every malformed shape is bad_response", () => {
    const numberFields = [
      "cost_price",
      "selling_price",
      "quantity_purchased",
      "quantity_remaining",
    ];
    const cases: unknown[] = [
      "not json",
      {},
      [null],
      [[]],
      [{ ...batch, id: 1 }],
      ...numberFields.flatMap((f) => [
        [{ ...batch, [f]: 1.5 }],
        [{ ...batch, [f]: -1 }],
        [{ ...batch, [f]: "4" }],
        [{ ...batch, [f]: null }],
        [{ ...batch, [f]: undefined }],
      ]),
      [{ ...batch, status: "gone" }],
      [{ ...batch, status: undefined }],
      [{ ...batch, approved_at: 5 }],
      [{ ...batch, approved_at: undefined }],
      [{ ...batch, stock_adjustments: null }],
      [{ ...batch, stock_adjustments: undefined }],
      [{ ...batch, stock_adjustments: [{ ...adj, quantity_change: 0 }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, quantity_change: 1.5 }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, quantity_change: "2" }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, category: "lost" }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, adjusted_by: 7 }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, adjusted_by: undefined }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, reason: null }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, created_at: 1 }] }],
      [{ ...batch, stock_adjustments: [{ ...adj, id: null }] }],
      [batch, { ...batch, cost_price: -1 }],
    ];
    for (const c of cases) expect(isBad(c)).toBe(true);
  });
});

describe("parseStockItem", () => {
  it("reads the first row, null for [], bad_response otherwise", () => {
    expect(
      parseStockItem('[{"id":"i","name":"Rice","unit":"bag","active":false}]'),
    ).toEqual({ id: "i", name: "Rice", unit: "bag", active: false });
    expect(parseStockItem("[]")).toBeNull();
    expect(() => parseStockItem('[{"id":"i","name":"R","unit":"b"}]')).toThrow(
      AdminApiError,
    );
    expect(() => parseStockItem("{}")).toThrow(AdminApiError);
  });
});

describe("depletedCountLine", () => {
  it("shows the three forms", () => {
    expect(depletedCountLine(20, 45)).toBe("Showing 20 of 45");
    expect(depletedCountLine(45, 45)).toBe("45 depleted batches");
    expect(depletedCountLine(1, 1)).toBe("1 depleted batch");
  });
});
