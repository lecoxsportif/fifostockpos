import { describe, expect, expectTypeOf, it } from "vitest";
import type { ZodType } from "zod";
import {
  InventoryBatchSchema,
  ItemSchema,
  NAME_MAX,
  PaymentMethodSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  PurchaseSubmissionSchema,
  QuantitySchema,
  RefundSchema,
  RoleSchema,
  SaleLineSchema,
  SaleSchema,
  UNIT_MAX,
  ShiftSchema,
  makolaUnitCost,
  type Shift,
} from "./index";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Distinct field paths (dot-joined) that failed; empty array if parsing succeeded. */
function failedFields(schema: ZodType, input: unknown): string[] {
  const r = schema.safeParse(input);
  return r.success
    ? []
    : [...new Set(r.error.issues.map((i) => i.path.join(".")))];
}

describe("enums", () => {
  it("Role accepts only admin, buyer, cashier", () => {
    for (const v of ["admin", "buyer", "cashier"]) {
      expect(RoleSchema.safeParse(v).success).toBe(true);
    }
    for (const v of ["Admin", "BUYER", "owner", "", 1, null]) {
      expect(RoleSchema.safeParse(v).success).toBe(false);
    }
  });

  it("PaymentMethod accepts only cash, card, mobile_money", () => {
    for (const v of ["cash", "card", "mobile_money"]) {
      expect(PaymentMethodSchema.safeParse(v).success).toBe(true);
    }
    for (const v of ["Cash", "CARD", "mobile-money", "momo", ""]) {
      expect(PaymentMethodSchema.safeParse(v).success).toBe(false);
    }
  });
});

describe("money and quantities", () => {
  it("money is a non-negative integer number of pesewas", () => {
    expect(PesewasSchema.parse(1250)).toBe(1250);
    expect(PesewasSchema.parse(0)).toBe(0);
    for (const v of [12.5, "1250", NaN, Infinity, -1, -1250]) {
      expect(PesewasSchema.safeParse(v).success).toBe(false);
    }
  });

  it("money above MAX_SAFE_INTEGER is rejected", () => {
    expect(PesewasSchema.parse(Number.MAX_SAFE_INTEGER)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(PesewasSchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(
      false,
    );
    expect(PesewasSchema.safeParse(2 ** 60).success).toBe(false);
  });

  it("purchased/sold/refunded quantities are integers of at least 1", () => {
    expect(PositiveQuantitySchema.parse(1)).toBe(1);
    for (const v of [0, -1, 1.5, "2", NaN]) {
      expect(PositiveQuantitySchema.safeParse(v).success).toBe(false);
    }
    expect(
      PositiveQuantitySchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success,
    ).toBe(false);
  });

  it("remaining quantity may be 0 but not negative or fractional", () => {
    expect(QuantitySchema.parse(0)).toBe(0);
    for (const v of [-1, 1.5]) {
      expect(QuantitySchema.safeParse(v).success).toBe(false);
    }
    expect(QuantitySchema.safeParse(Number.MAX_SAFE_INTEGER + 1).success).toBe(
      false,
    );
  });
});

describe("Item", () => {
  const valid = {
    id: id(1),
    name: "Sardines",
    barcode: "6001234567890",
    unit: "400g tin",
    reorderThreshold: 10,
    targetStock: 50,
    active: true,
  };

  it("accepts a valid item, with or without barcode", () => {
    expect(ItemSchema.safeParse(valid).success).toBe(true);
    const { barcode: _barcode, ...noBarcode } = valid;
    void _barcode;
    expect(ItemSchema.safeParse(noBarcode).success).toBe(true);
  });

  it("rejects blank name, empty barcode and blank unit", () => {
    expect(failedFields(ItemSchema, { ...valid, name: "   " })).toEqual([
      "name",
    ]);
    expect(failedFields(ItemSchema, { ...valid, name: undefined })).toEqual([
      "name",
    ]);
    expect(failedFields(ItemSchema, { ...valid, barcode: "" })).toEqual([
      "barcode",
    ]);
    expect(failedFields(ItemSchema, { ...valid, unit: " " })).toEqual(["unit"]);
    expect(failedFields(ItemSchema, { ...valid, unit: undefined })).toEqual([
      "unit",
    ]);
  });

  it("rejects negative or fractional thresholds and non-boolean active", () => {
    expect(
      failedFields(ItemSchema, { ...valid, reorderThreshold: -1 }),
    ).toEqual(["reorderThreshold"]);
    expect(failedFields(ItemSchema, { ...valid, targetStock: 1.5 })).toEqual([
      "targetStock",
    ]);
    expect(failedFields(ItemSchema, { ...valid, active: "yes" })).toEqual([
      "active",
    ]);
  });

  it("trims barcode, rejects a whitespace-only one", () => {
    const r = ItemSchema.safeParse({ ...valid, barcode: " 6001 " });
    expect(r.success && r.data.barcode).toBe("6001");
    expect(failedFields(ItemSchema, { ...valid, barcode: "   " })).toEqual([
      "barcode",
    ]);
  });

  it("treats null, undefined and an omitted barcode or mergedInto alike", () => {
    const { barcode: _b, ...omitted } = valid;
    void _b;
    for (const field of ["barcode", "mergedInto"] as const) {
      const results = [
        ItemSchema.parse({ ...omitted, [field]: null }),
        ItemSchema.parse({ ...omitted, [field]: undefined }),
        ItemSchema.parse(omitted),
      ];
      for (const r of results) {
        expect(r[field]).toBeUndefined();
        expect(r).toEqual(results[2]);
      }
    }
    expect(ItemSchema.parse({ ...valid, mergedInto: id(2) }).mergedInto).toBe(
      id(2),
    );
    expect(failedFields(ItemSchema, { ...valid, mergedInto: "x" })).toEqual([
      "mergedInto",
    ]);
  });

  it("limits name to NAME_MAX and unit to UNIT_MAX after trimming", () => {
    expect(NAME_MAX).toBe(100);
    expect(UNIT_MAX).toBe(30);
    expect(
      ItemSchema.safeParse({ ...valid, name: "a".repeat(100) }).success,
    ).toBe(true);
    expect(
      failedFields(ItemSchema, { ...valid, name: "a".repeat(101) }),
    ).toEqual(["name"]);
    expect(
      ItemSchema.safeParse({ ...valid, unit: "b".repeat(30) }).success,
    ).toBe(true);
    expect(
      failedFields(ItemSchema, { ...valid, unit: "b".repeat(31) }),
    ).toEqual(["unit"]);
    const padded = ItemSchema.parse({
      ...valid,
      name: ` ${"a".repeat(100)} `,
      unit: `  ${"b".repeat(30)}  `,
    });
    expect(padded.name).toBe("a".repeat(100));
    expect(padded.unit).toBe("b".repeat(30));
  });

  it("gives the target stock issue a path, code and message", () => {
    const r = ItemSchema.safeParse({
      ...valid,
      reorderThreshold: 20,
      targetStock: 19,
    });
    expect(r.success).toBe(false);
    const issue = r.error?.issues.find((i) => i.code === "custom");
    expect(issue?.path).toEqual(["targetStock"]);
    expect(issue?.params).toEqual({ code: "target_below_threshold" });
    expect(issue?.message).toBe(
      "Target stock must not be below the reorder threshold",
    );
  });

  it("rejects target stock below reorder threshold, allows equal", () => {
    expect(
      failedFields(ItemSchema, {
        ...valid,
        reorderThreshold: 20,
        targetStock: 19,
      }),
    ).toEqual(["targetStock"]);
    expect(
      ItemSchema.safeParse({ ...valid, reorderThreshold: 20, targetStock: 20 })
        .success,
    ).toBe(true);
  });
});

describe("PurchaseSubmission", () => {
  const melchior = {
    id: id(2),
    mode: "melchior",
    status: "pending",
    itemId: id(1),
    buyerId: id(3),
    quantity: 4,
    unitCost: 500,
    capturedAt: "2026-11-13T09:30:00Z",
    gpsLatitude: 5.6037,
    gpsLongitude: -0.187,
  };
  const makola = {
    ...melchior,
    mode: "makola",
    totalPaid: 2000,
    photoPath: "receipts/abc.jpg",
  };
  const S = PurchaseSubmissionSchema;

  it("accepts valid melchior (no totalPaid or photo) and makola entries", () => {
    expect(S.safeParse(melchior).success).toBe(true);
    expect(S.safeParse(makola).success).toBe(true);
    expect(S.safeParse({ ...melchior, status: "approved" }).success).toBe(true);
  });

  it("rejects bad mode and status", () => {
    expect(failedFields(S, { ...melchior, mode: "online" })).toEqual(["mode"]);
    expect(failedFields(S, { ...melchior, status: "done" })).toEqual([
      "status",
    ]);
  });

  it("rejects non-UUID id", () => {
    expect(failedFields(S, { ...melchior, id: "123" })).toEqual(["id"]);
  });

  it("makola requires totalPaid and photoPath", () => {
    expect(failedFields(S, { ...makola, totalPaid: undefined })).toEqual([
      "totalPaid",
    ]);
    expect(failedFields(S, { ...makola, photoPath: undefined })).toEqual([
      "photoPath",
    ]);
    expect(failedFields(S, { ...makola, photoPath: "" })).toEqual([
      "photoPath",
    ]);
  });

  it("rejected requires a reason", () => {
    const rejected = { ...melchior, status: "rejected" };
    expect(failedFields(S, rejected)).toEqual(["rejectionReason"]);
    expect(failedFields(S, { ...rejected, rejectionReason: "  " })).toEqual([
      "rejectionReason",
    ]);
    expect(
      S.safeParse({ ...rejected, rejectionReason: "Price too high" }).success,
    ).toBe(true);
  });

  it("rejectionReason is only allowed when status is rejected", () => {
    for (const status of ["pending", "approved"]) {
      for (const rejectionReason of ["Price too high", "", "   "]) {
        expect(
          failedFields(S, { ...melchior, status, rejectionReason }),
        ).toEqual(["rejectionReason"]);
      }
      expect(S.safeParse({ ...melchior, status }).success).toBe(true);
    }
  });

  it("capture time must be an ISO timestamp", () => {
    expect(failedFields(S, { ...melchior, capturedAt: "13/11/2026" })).toEqual([
      "capturedAt",
    ]);
    expect(
      S.safeParse({ ...melchior, capturedAt: "2026-11-13T09:30:00+00:00" })
        .success,
    ).toBe(true);
  });

  it("GPS latitude is -90..90 and longitude -180..180", () => {
    expect(failedFields(S, { ...melchior, gpsLatitude: 90.1 })).toEqual([
      "gpsLatitude",
    ]);
    expect(failedFields(S, { ...melchior, gpsLatitude: -90.1 })).toEqual([
      "gpsLatitude",
    ]);
    expect(failedFields(S, { ...melchior, gpsLongitude: 180.1 })).toEqual([
      "gpsLongitude",
    ]);
    expect(failedFields(S, { ...melchior, gpsLongitude: -180.1 })).toEqual([
      "gpsLongitude",
    ]);
    expect(
      S.safeParse({ ...melchior, gpsLatitude: -90, gpsLongitude: 180 }).success,
    ).toBe(true);
  });

  it("GPS is optional: melchior and makola parse with both omitted", () => {
    const noGps: Record<string, unknown> = { ...melchior };
    delete noGps.gpsLatitude;
    delete noGps.gpsLongitude;
    expect(S.safeParse(noGps).success).toBe(true);
    expect(
      S.safeParse({
        ...noGps,
        mode: "makola",
        totalPaid: 2000,
        photoPath: "receipts/abc.jpg",
      }).success,
    ).toBe(true);
  });

  it("GPS is both-or-neither, failing on the missing field", () => {
    expect(failedFields(S, { ...melchior, gpsLongitude: undefined })).toEqual([
      "gpsLongitude",
    ]);
    expect(failedFields(S, { ...melchior, gpsLatitude: undefined })).toEqual([
      "gpsLatitude",
    ]);
  });

  it("GPS rejects null, NaN and Infinity", () => {
    expect(failedFields(S, { ...melchior, gpsLatitude: null })).toContain(
      "gpsLatitude",
    );
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(failedFields(S, { ...melchior, gpsLatitude: bad })).toEqual([
        "gpsLatitude",
      ]);
      expect(failedFields(S, { ...melchior, gpsLongitude: bad })).toEqual([
        "gpsLongitude",
      ]);
    }
  });

  it("GPS accepts the boundaries", () => {
    for (const [gpsLatitude, gpsLongitude] of [
      [90, 180],
      [-90, -180],
    ]) {
      expect(
        S.safeParse({ ...melchior, gpsLatitude, gpsLongitude }).success,
      ).toBe(true);
    }
  });

  it("makola unit cost must equal totalPaid / quantity rounded half up", () => {
    // exact
    expect(
      S.safeParse({ ...makola, totalPaid: 2000, quantity: 4, unitCost: 500 })
        .success,
    ).toBe(true);
    // 1000 / 3 = 333.33 -> 333
    expect(
      S.safeParse({ ...makola, totalPaid: 1000, quantity: 3, unitCost: 333 })
        .success,
    ).toBe(true);
    expect(
      failedFields(S, {
        ...makola,
        totalPaid: 1000,
        quantity: 3,
        unitCost: 334,
      }),
    ).toEqual(["unitCost"]);
    // 2000 / 3 = 666.67 -> 667
    expect(
      S.safeParse({ ...makola, totalPaid: 2000, quantity: 3, unitCost: 667 })
        .success,
    ).toBe(true);
    // 10 / 4 = 2.5 exactly -> half rounds UP to 3
    expect(
      S.safeParse({ ...makola, totalPaid: 10, quantity: 4, unitCost: 3 })
        .success,
    ).toBe(true);
    expect(
      failedFields(S, { ...makola, totalPaid: 10, quantity: 4, unitCost: 2 }),
    ).toEqual(["unitCost"]);
  });

  it("never throws for invalid quantity or totalPaid; reports the field", () => {
    const badQuantities = [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      1e300,
      "4",
      null,
      undefined,
      {},
    ];
    for (const quantity of badQuantities) {
      let fields: string[] = [];
      expect(() => {
        fields = failedFields(S, { ...makola, quantity });
      }, String(quantity)).not.toThrow();
      expect(fields, String(quantity)).toEqual(["quantity"]);
    }
    const badTotals = [-1, 1.5, NaN, Infinity, 2 ** 60, "2000", null, {}];
    for (const totalPaid of badTotals) {
      let fields: string[] = [];
      expect(() => {
        fields = failedFields(S, { ...makola, totalPaid });
      }, String(totalPaid)).not.toThrow();
      expect(fields, String(totalPaid)).toEqual(["totalPaid"]);
    }
  });

  it("never throws for non-object input", () => {
    for (const input of [null, undefined, 0, "x", [], NaN]) {
      expect(() => S.safeParse(input)).not.toThrow();
      expect(S.safeParse(input).success).toBe(false);
    }
  });

  it("makolaUnitCost rounds half up with exact integers", () => {
    expect(makolaUnitCost(10, 4)).toBe(3);
    expect(makolaUnitCost(9, 4)).toBe(2);
    expect(makolaUnitCost(1, 3)).toBe(0);
    expect(makolaUnitCost(2, 3)).toBe(1);
    expect(makolaUnitCost(Number.MAX_SAFE_INTEGER, 1)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("melchior unit cost is not checked against totalPaid", () => {
    expect(S.safeParse({ ...melchior, unitCost: 123 }).success).toBe(true);
  });
});

describe("InventoryBatch", () => {
  const valid = {
    id: id(4),
    itemId: id(1),
    sourceSubmissionId: id(2),
    costPrice: 500,
    sellingPrice: 650,
    quantityPurchased: 10,
    quantityRemaining: 10,
    status: "active",
    approvedAt: "2026-11-13T10:00:00Z",
  };
  const S = InventoryBatchSchema;

  it("accepts active, queued and depleted batches in a valid state", () => {
    expect(S.safeParse(valid).success).toBe(true);
    expect(S.safeParse({ ...valid, status: "queued" }).success).toBe(true);
    expect(
      S.safeParse({ ...valid, status: "depleted", quantityRemaining: 0 })
        .success,
    ).toBe(true);
    expect(S.safeParse({ ...valid, quantityRemaining: 3 }).success).toBe(true);
  });

  it("sourceSubmissionId may be omitted or null, never malformed", () => {
    const omitted = { ...valid, sourceSubmissionId: undefined };
    expect(S.safeParse(omitted).success).toBe(true);
    expect(S.safeParse({ ...valid, sourceSubmissionId: null }).success).toBe(
      true,
    );
    expect(failedFields(S, { ...valid, sourceSubmissionId: "x" })).toEqual([
      "sourceSubmissionId",
    ]);
    expect(failedFields(S, { ...valid, sourceSubmissionId: "" })).toEqual([
      "sourceSubmissionId",
    ]);
  });

  it("queued accepts approvedAt omitted, null or set", () => {
    const omitted = { ...valid, approvedAt: undefined };
    const queued = { status: "queued" };
    expect(S.safeParse({ ...omitted, ...queued }).success).toBe(true);
    expect(S.safeParse({ ...valid, ...queued, approvedAt: null }).success).toBe(
      true,
    );
    expect(S.safeParse({ ...valid, ...queued }).success).toBe(true);
  });

  it("active and depleted require approvedAt", () => {
    const omitted = { ...valid, approvedAt: undefined };
    const depleted = { status: "depleted", quantityRemaining: 0 };
    expect(failedFields(S, omitted)).toEqual(["approvedAt"]);
    expect(failedFields(S, { ...valid, approvedAt: null })).toEqual([
      "approvedAt",
    ]);
    expect(failedFields(S, { ...omitted, ...depleted })).toEqual([
      "approvedAt",
    ]);
    expect(
      failedFields(S, { ...valid, ...depleted, approvedAt: null }),
    ).toEqual(["approvedAt"]);
  });

  it("a present approvedAt must be an ISO timestamp on every status", () => {
    const depleted = { status: "depleted", quantityRemaining: 0 };
    for (const extra of [{}, { status: "queued" }, depleted]) {
      expect(
        failedFields(S, { ...valid, ...extra, approvedAt: "yesterday" }),
      ).toEqual(["approvedAt"]);
    }
  });

  it("breaking approvedAt and quantityRemaining together fails on both", () => {
    expect(
      failedFields(S, {
        ...valid,
        approvedAt: null,
        quantityRemaining: 0,
      }).sort(),
    ).toEqual(["approvedAt", "quantityRemaining"]);
  });

  it("rejects unknown status", () => {
    expect(failedFields(S, { ...valid, status: "open" })).toEqual(["status"]);
  });

  it("rejects remaining greater than purchased", () => {
    expect(failedFields(S, { ...valid, quantityRemaining: 11 })).toEqual([
      "quantityRemaining",
    ]);
  });

  it("depleted must have remaining 0", () => {
    expect(
      failedFields(S, { ...valid, status: "depleted", quantityRemaining: 1 }),
    ).toEqual(["quantityRemaining"]);
  });

  it("active or queued must have remaining above 0", () => {
    expect(failedFields(S, { ...valid, quantityRemaining: 0 })).toEqual([
      "quantityRemaining",
    ]);
    expect(
      failedFields(S, { ...valid, status: "queued", quantityRemaining: 0 }),
    ).toEqual(["quantityRemaining"]);
  });

  it("money and purchased quantity follow the base rules", () => {
    expect(failedFields(S, { ...valid, costPrice: 5.5 })).toEqual([
      "costPrice",
    ]);
    expect(failedFields(S, { ...valid, sellingPrice: -1 })).toEqual([
      "sellingPrice",
    ]);
    expect(
      failedFields(S, {
        ...valid,
        quantityPurchased: 0,
        quantityRemaining: 0,
        status: "depleted",
      }),
    ).toEqual(["quantityPurchased"]);
  });
});

describe("SaleLine", () => {
  const valid = {
    id: id(5),
    saleId: id(6),
    itemId: id(1),
    quantity: 2,
    chargedUnitPrice: 650,
  };
  const MAX = Number.MAX_SAFE_INTEGER;

  it("accepts a valid line", () => {
    expect(SaleLineSchema.parse(valid).chargedUnitPrice).toBe(650);
  });

  it("rejects ids that are not UUIDs", () => {
    for (const key of ["id", "saleId", "itemId"]) {
      expect(failedFields(SaleLineSchema, { ...valid, [key]: "x" })).toEqual([
        key,
      ]);
    }
  });

  it("accepts quantity 1 and the maximum, rejects the rest", () => {
    for (const quantity of [1, MAX]) {
      expect(SaleLineSchema.safeParse({ ...valid, quantity }).success).toBe(
        true,
      );
    }
    for (const quantity of [0, -1, 1.5, NaN, Infinity, MAX + 1]) {
      expect(failedFields(SaleLineSchema, { ...valid, quantity })).toEqual([
        "quantity",
      ]);
    }
  });

  it("accepts price 0 (free item) and the maximum, rejects the rest", () => {
    for (const chargedUnitPrice of [0, MAX]) {
      expect(
        SaleLineSchema.safeParse({ ...valid, chargedUnitPrice }).success,
      ).toBe(true);
    }
    for (const chargedUnitPrice of [-1, 6.5, NaN, Infinity, MAX + 1]) {
      expect(
        failedFields(SaleLineSchema, { ...valid, chargedUnitPrice }),
      ).toEqual(["chargedUnitPrice"]);
    }
  });
});

describe("Sale", () => {
  const line = {
    id: id(5),
    saleId: id(6),
    itemId: id(1),
    quantity: 2,
    chargedUnitPrice: 650,
  };
  const valid = {
    id: id(6),
    shiftId: id(7),
    lines: [line],
    paymentMethod: "mobile_money",
    paymentReference: "MM-12345",
    deviceTime: "2026-11-13T11:00:00Z",
  };

  it("accepts a valid sale, with or without payment reference", () => {
    expect(SaleSchema.safeParse(valid).success).toBe(true);
    expect(
      SaleSchema.safeParse({ ...valid, paymentReference: undefined }).success,
    ).toBe(true);
  });

  it("requires shiftId to be a UUID, without checking the shift", () => {
    expect(failedFields(SaleSchema, { ...valid, shiftId: undefined })).toEqual([
      "shiftId",
    ]);
    for (const shiftId of ["x", ""]) {
      expect(failedFields(SaleSchema, { ...valid, shiftId })).toEqual([
        "shiftId",
      ]);
    }
    expect(SaleSchema.parse(valid).shiftId).toBe(id(7));
  });

  it("rejects blank payment references", () => {
    for (const paymentReference of ["", "   ", "\t\n"]) {
      expect(failedFields(SaleSchema, { ...valid, paymentReference })).toEqual([
        "paymentReference",
      ]);
    }
  });

  it("keeps a reference with surrounding spaces as sent", () => {
    const r = SaleSchema.parse({ ...valid, paymentReference: " MM-12345 " });
    expect(r.paymentReference).toBe(" MM-12345 ");
  });

  it("rejects a null payment reference (omitted means undefined)", () => {
    expect(
      failedFields(SaleSchema, { ...valid, paymentReference: null }),
    ).toEqual(["paymentReference"]);
  });

  it("strips cashierId and createdAt, which the database sets", () => {
    const r = SaleSchema.parse({
      ...valid,
      cashierId: id(8),
      createdAt: "2026-11-13T11:00:00Z",
    });
    expect(r).not.toHaveProperty("cashierId");
    expect(r).not.toHaveProperty("createdAt");
  });

  it("rejects an empty sale", () => {
    expect(failedFields(SaleSchema, { ...valid, lines: [] })).toEqual([
      "lines",
    ]);
  });

  it("reports the failing field inside a line", () => {
    expect(
      failedFields(SaleSchema, { ...valid, lines: [{ ...line, quantity: 0 }] }),
    ).toEqual(["lines.0.quantity"]);
  });

  it("requires a valid payment method, ISO time, UUID", () => {
    expect(
      failedFields(SaleSchema, { ...valid, paymentMethod: undefined }),
    ).toEqual(["paymentMethod"]);
    expect(
      failedFields(SaleSchema, { ...valid, paymentMethod: "cheque" }),
    ).toEqual(["paymentMethod"]);
    expect(
      failedFields(SaleSchema, { ...valid, deviceTime: "yesterday" }),
    ).toEqual(["deviceTime"]);
    expect(failedFields(SaleSchema, { ...valid, id: "nope" })).toEqual(["id"]);
  });

  it("reports every broken rule at once", () => {
    expect(
      failedFields(SaleSchema, {
        ...valid,
        shiftId: undefined,
        paymentReference: "  ",
      }).sort(),
    ).toEqual(["paymentReference", "shiftId"]);
  });
});

describe("Refund", () => {
  const valid = {
    id: id(7),
    saleLineId: id(5),
    quantity: 1,
    reason: "Damaged tin",
    refundMethod: "cash",
    deviceTime: "2026-11-13T11:00:00Z",
  };
  const fails = (patch: Record<string, unknown>) =>
    failedFields(RefundSchema, { ...valid, ...patch });

  it("accepts a valid refund", () => {
    expect(RefundSchema.safeParse(valid).success).toBe(true);
  });

  it("refundMethod accepts cash, card and mobile_money", () => {
    for (const refundMethod of ["cash", "card", "mobile_money"]) {
      expect(RefundSchema.safeParse({ ...valid, refundMethod }).success).toBe(
        true,
      );
    }
  });

  it("refundMethod omitted, empty, unknown or null is rejected", () => {
    for (const refundMethod of [undefined, "", "cheque", null]) {
      expect(fails({ refundMethod })).toEqual(["refundMethod"]);
    }
  });

  it("the old key paymentMethod without refundMethod fails", () => {
    expect(fails({ refundMethod: undefined, paymentMethod: "cash" })).toEqual([
      "refundMethod",
    ]);
  });

  it("deviceTime accepts UTC and offset timestamps", () => {
    for (const deviceTime of [
      "2026-11-13T11:00:00Z",
      "2026-11-13T11:00:00+01:00",
    ]) {
      expect(RefundSchema.safeParse({ ...valid, deviceTime }).success).toBe(
        true,
      );
    }
  });

  it("deviceTime omitted, text or empty is rejected", () => {
    for (const deviceTime of [undefined, "yesterday", ""]) {
      expect(fails({ deviceTime })).toEqual(["deviceTime"]);
    }
  });

  it("blank reasons are rejected", () => {
    for (const reason of ["", "  ", "\t\n"]) {
      expect(fails({ reason })).toEqual(["reason"]);
    }
  });

  it("a reason with text is kept as sent, spaces included", () => {
    expect(
      RefundSchema.parse({ ...valid, reason: " Damaged tin " }).reason,
    ).toBe(" Damaged tin ");
  });

  it("quantity accepts 1 and the largest safe integer", () => {
    for (const quantity of [1, Number.MAX_SAFE_INTEGER]) {
      expect(RefundSchema.safeParse({ ...valid, quantity }).success).toBe(true);
    }
  });

  it("quantity below 1, fractional, not finite or too large is rejected", () => {
    for (const quantity of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(fails({ quantity })).toEqual(["quantity"]);
    }
  });

  it("ids that are not UUIDs are rejected", () => {
    expect(fails({ id: "1" })).toEqual(["id"]);
    expect(fails({ saleLineId: "1" })).toEqual(["saleLineId"]);
  });
});

describe("Shift", () => {
  const open = {
    id: id(8),
    cashierId: id(9),
    openedAt: "2026-11-13T08:00:00Z",
    openingFloat: 5000,
  };
  const closed = {
    ...open,
    closedAt: "2026-11-13T17:00:00Z",
    countedCash: 120000,
  };

  it("accepts an open shift and a closed shift", () => {
    expect(ShiftSchema.safeParse(open).success).toBe(true);
    expect(ShiftSchema.parse(closed).countedCash).toBe(120000);
  });

  it("opening float and counted cash must be non-negative integer pesewas", () => {
    expect(failedFields(ShiftSchema, { ...open, openingFloat: -1 })).toEqual([
      "openingFloat",
    ]);
    expect(failedFields(ShiftSchema, { ...open, openingFloat: 50.5 })).toEqual([
      "openingFloat",
    ]);
    expect(failedFields(ShiftSchema, { ...closed, countedCash: -5 })).toEqual([
      "countedCash",
    ]);
    expect(failedFields(ShiftSchema, { ...closed, countedCash: 1.5 })).toEqual([
      "countedCash",
    ]);
    expect(ShiftSchema.safeParse({ ...closed, countedCash: 0 }).success).toBe(
      true,
    );
  });

  it("rejects closedAt earlier than openedAt", () => {
    expect(
      failedFields(ShiftSchema, {
        ...closed,
        closedAt: "2026-11-13T07:59:59Z",
      }),
    ).toEqual(["closedAt"]);
    expect(
      ShiftSchema.safeParse({ ...closed, closedAt: closed.openedAt }).success,
    ).toBe(true);
  });

  it("an open shift has no counted cash", () => {
    expect(failedFields(ShiftSchema, { ...open, countedCash: 1000 })).toEqual([
      "countedCash",
    ]);
  });

  it("blind count: expected cash and variance never reach the cashier type", () => {
    const parsed = ShiftSchema.parse({
      ...closed,
      expectedCash: 130000,
      variance: -10000,
    });
    expect(parsed).not.toHaveProperty("expectedCash");
    expect(parsed).not.toHaveProperty("variance");
    expect(parsed.countedCash).toBe(120000);
    expectTypeOf<Shift>().not.toHaveProperty("expectedCash");
    expectTypeOf<Shift>().not.toHaveProperty("variance");
  });
});
