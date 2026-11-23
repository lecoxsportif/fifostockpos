import { describe, expect, it } from "vitest";
import { MSG_NO_ANSWER, MSG_SESSION_ENDED, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";
import {
  barcodeLine,
  buyerLabel,
  capturedLine,
  flagLine,
  formatClock,
  formatDateTime,
  isNewItem,
  itemLabel,
  mapActionError,
  quantityLine,
  submittedLine,
  totalPaidLine,
  unitCostLine,
  modeLabel,
} from "./format";
import { gpsLine } from "./gps";

describe("A. texts and time", () => {
  it("A3: the row texts", () => {
    expect(modeLabel("melchior")).toBe("Melchior");
    expect(modeLabel("makola")).toBe("Makola");
    expect(buyerLabel("3f9a1c2e-1111-4222-8333-444455556666")).toBe(
      "Buyer 3f9a1c2e",
    );
    expect(itemLabel("Tomato Paste", "400g tin")).toBe(
      "Tomato Paste (400g tin)",
    );
    expect(quantityLine(12)).toBe("Quantity: 12");
    expect(unitCostLine(1250, false)).toBe("Unit cost: GHS 12.50");
    expect(barcodeLine("5449000000996")).toBe("Barcode: 5449000000996");
    expect(barcodeLine(null)).toBe("Barcode: none");
  });

  it("A4: the Makola texts", () => {
    expect(totalPaidLine(15000)).toBe("Total paid: GHS 150.00");
    expect(unitCostLine(1250, true)).toBe("Unit cost: GHS 12.50 (calculated)");
  });

  // vitest.setup.ts pins the zone to Pacific/Auckland (UTC+13 in November), where
  // the local day is not the UTC day.
  it("A5: local time zone, not UTC", () => {
    const iso = "2026-11-16T14:05:00Z";
    expect(formatDateTime(iso)).toBe("17 Nov 2026, 03:05");
    expect(submittedLine(iso)).toBe("Submitted 17 Nov 2026, 03:05");
    expect(capturedLine("2026-11-16T13:58:00+00:00")).toBe(
      "Captured 17 Nov 2026, 02:58",
    );
  });

  it("A5: another zone gives another reading of the same instant", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      expect(formatDateTime("2026-11-16T14:05:00Z")).toBe("16 Nov 2026, 09:05");
    } finally {
      process.env.TZ = before;
    }
  });

  it("A5: day without a zero, padded hours and minutes, microseconds", () => {
    expect(formatDateTime("2026-01-05T04:07:00.123456+13:00")).toBe(
      "5 Jan 2026, 04:07",
    );
    expect(formatDateTime("2026-12-31T10:59:59Z")).toBe("31 Dec 2026, 23:59");
  });

  it("A5: a bad timestamp is `time unknown`", () => {
    expect(formatDateTime("nope")).toBe("time unknown");
    expect(submittedLine("")).toBe("Submitted time unknown");
  });

  it("G: the Updated clock is HH:mm:ss", () => {
    expect(formatClock(new Date("2026-11-16T04:05:09Z"))).toBe("17:05:09");
  });

  it("A6: the new item rule", () => {
    const base = { createdBy: "u", creatorRole: "buyer", batchCount: 0 };
    expect(isNewItem(base)).toBe(true);
    expect(isNewItem({ ...base, batchCount: 1 })).toBe(false);
    expect(isNewItem({ ...base, creatorRole: "admin" })).toBe(false);
    expect(isNewItem({ ...base, createdBy: null })).toBe(false);
    expect(isNewItem({ ...base, creatorRole: null })).toBe(false);
  });
});

describe("A7: flag line", () => {
  it("maps each reason in order", () => {
    expect(
      flagLine({ reasons: ["duplicate_hash", "time_gap"], gap_seconds: 90000 }),
    ).toBe(
      "Suspect photo: same photo as an earlier submission; photo taken more than 24 h before upload",
    );
  });

  it("time_gap by the sign of gap_seconds", () => {
    expect(flagLine({ reasons: ["time_gap"], gap_seconds: -400 })).toBe(
      "Suspect photo: photo time is in the future",
    );
    for (const d of [
      { reasons: ["time_gap"], gap_seconds: 0 },
      { reasons: ["time_gap"] },
    ])
      expect(flagLine(d)).toBe(
        "Suspect photo: photo time does not match the upload",
      );
  });

  it("an unknown key, and no usable reasons", () => {
    expect(flagLine({ reasons: ["x"] })).toBe(
      "Suspect photo: unknown reason (x)",
    );
    for (const d of [{ reasons: [] }, {}, { reasons: "x" }, null, 5])
      expect(flagLine(d)).toBe("Suspect photo: reason unknown");
  });
});

describe("D/E: error mapping is by code and kind, not by status", () => {
  const e = (kind: Fail["kind"], code?: string): Fail =>
    code === undefined ? { kind } : { kind, code };

  it.each([
    ["approve", e("server", "55000"), "Already actioned", true],
    ["reject", e("server", "55000"), "Already actioned", true],
    ["approve", e("server", "P0002"), "Submission not found", true],
    ["approve", e("forbidden"), "You are not allowed to do this", false],
    ["approve", e("server", "42501"), "You are not allowed to do this", false],
    ["reject", e("server", "22023"), "Enter a reason", false],
    [
      "approve",
      e("server", "22023"),
      "The price was rejected. Check it and try again",
      false,
    ],
    ["approve", e("no_answer"), MSG_NO_ANSWER, false],
    ["reject", e("no_answer"), MSG_NO_ANSWER, false],
    ["approve", e("unauthorized"), MSG_SESSION_ENDED, false],
    ["approve", e("server"), MSG_WRONG, false],
    ["approve", e("bad_response", "XX000"), MSG_WRONG, false],
  ] as const)("%s %#", (kind, error, message, remove) => {
    expect(mapActionError(error, kind)).toMatchObject({ message, remove });
  });

  it("only a session that ended is flagged as such", () => {
    expect(mapActionError(e("unauthorized"), "approve").session).toBe(true);
    expect(mapActionError(e("no_answer"), "approve").session).toBe(false);
    expect(mapActionError(e("server"), "approve").session).toBe(false);
  });
});

describe("GPS line", () => {
  it("shows five decimals as plain text", () => {
    expect(gpsLine(5.6037, -0.187)).toBe("GPS: 5.60370, -0.18700");
    expect(gpsLine(0, 0)).toBe("GPS: 0.00000, 0.00000");
    expect(gpsLine(5.123456789, 179.999999)).toBe("GPS: 5.12346, 180.00000");
  });
  it("says not recorded when either is missing", () => {
    expect(gpsLine(null, null)).toBe("GPS: not recorded");
    expect(gpsLine(5.6, null)).toBe("GPS: not recorded");
    expect(gpsLine(undefined, 1)).toBe("GPS: not recorded");
    expect(gpsLine("5.6", "1")).toBe("GPS: not recorded");
    expect(gpsLine(Number.NaN, 1)).toBe("GPS: not recorded");
  });
});
