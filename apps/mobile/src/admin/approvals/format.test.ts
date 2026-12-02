import { AdminApiError } from "../api";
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

/** A phone whose local clock is 5 h 30 min ahead of UTC. */
class LocalPlus extends Date {
  private shifted() {
    return new Date(this.getTime() + (5 * 60 + 30) * 60_000);
  }
  getFullYear() {
    return this.shifted().getUTCFullYear();
  }
  getMonth() {
    return this.shifted().getUTCMonth();
  }
  getDate() {
    return this.shifted().getUTCDate();
  }
  getHours() {
    return this.shifted().getUTCHours();
  }
  getMinutes() {
    return this.shifted().getUTCMinutes();
  }
}
const Plus = LocalPlus as unknown as DateConstructor;

describe("A. texts and time", () => {
  it("A3: the row texts", () => {
    expect(modeLabel("melchior")).toBe("Melchior");
    expect(modeLabel("makola")).toBe("Makola");
    expect(buyerLabel("3f9a1c2e-1111-4222-8333-444455556666")).toBe(
      "Buyer 3f9a1c2e",
    );
    expect(buyerLabel("3f9a1c2e-1111-4222-8333-444455556666", null)).toBe(
      "Buyer 3f9a1c2e",
    );
    expect(buyerLabel("3f9a1c2e-1111-4222-8333-444455556666", "Kofi")).toBe(
      "Buyer Kofi",
    );
    expect(buyerLabel("3f9a1c2e-1111-4222-8333-444455556666", "   ")).toBe(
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

  it("A5: local getters, not UTC", () => {
    const iso = "2026-11-16T14:05:00Z";
    expect(formatDateTime(iso)).toBe("16 Nov 2026, 14:05");
    expect(formatDateTime(iso, Plus)).toBe("16 Nov 2026, 19:35");
    expect(submittedLine(iso, Plus)).toBe("Submitted 16 Nov 2026, 19:35");
    expect(capturedLine("2026-11-16T13:58:00+00:00")).toBe(
      "Captured 16 Nov 2026, 13:58",
    );
  });

  it("A5: day without a zero, padded hours and minutes, microseconds", () => {
    expect(formatDateTime("2026-01-05T04:07:00.123456+00:00")).toBe(
      "5 Jan 2026, 04:07",
    );
    expect(formatDateTime("2026-12-31T23:59:59Z")).toBe("31 Dec 2026, 23:59");
  });

  it("A5: a bad timestamp is `time unknown`", () => {
    expect(formatDateTime("nope")).toBe("time unknown");
    expect(submittedLine("")).toBe("Submitted time unknown");
  });

  it("G: the Updated clock is HH:mm:ss", () => {
    expect(formatClock(new Date("2026-11-16T04:05:09Z"))).toBe("04:05:09");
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
  const e = (
    kind: ConstructorParameters<typeof AdminApiError>[0],
    code?: string,
  ) => new AdminApiError(kind, undefined, { status: 500, code });
  const wrong = "Something went wrong. Try again.";
  const noAnswer = "No answer from the server. Try again.";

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
    ["approve", e("offline"), noAnswer, false],
    ["reject", e("timeout"), noAnswer, false],
    [
      "approve",
      e("unauthorized"),
      "Your session ended. Sign out and sign in again.",
      false,
    ],
    ["approve", e("server"), wrong, false],
    ["approve", e("bad_response", "XX000"), wrong, false],
  ] as const)("%s %#", (kind, error, message, remove) => {
    expect(mapActionError(error, kind)).toMatchObject({ message, remove });
  });

  it("only offline and timeout go to the connection", () => {
    expect(mapActionError(e("offline"), "approve").connection).toBe(true);
    expect(mapActionError(e("timeout"), "reject").connection).toBe(true);
    expect(mapActionError(e("server"), "approve").connection).toBe(false);
    expect(mapActionError(new Error("x"), "approve").message).toBe(wrong);
  });
});
