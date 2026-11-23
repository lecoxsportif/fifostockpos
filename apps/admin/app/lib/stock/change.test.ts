import { describe, expect, it } from "vitest";
import {
  checkChange,
  parseChange,
  validateAdjustment,
  type Category,
} from "./change";

const err = (text: string) => {
  const r = parseChange(text);
  return r.ok ? null : r.error;
};
const value = (text: string) => {
  const r = parseChange(text);
  return r.ok ? r.value : null;
};

describe("parseChange", () => {
  it.each([
    ["-2", -2],
    ["+5", 5],
    ["5", 5],
    [" -2 ", -2],
    ["007", 7],
    ["9007199254740991", 9007199254740991],
    ["-9007199254740991", -9007199254740991],
  ])("%j is valid and gives %d", (text, n) => {
    expect(value(text)).toBe(n);
  });

  it.each(["0", "+0", "-0", "000"])("%j is zero", (text) => {
    expect(err(text)).toBe("The change cannot be 0");
  });

  it.each(["", "   "])("%j is empty", (text) => {
    expect(err(text)).toBe("Enter the change, for example -2 or +5");
  });

  it.each(["1.5", "1e3", "1,000", "--2", "+", "-", "- 2", "abc", "٢"])(
    "%j is not a whole number",
    (text) => {
      expect(err(text)).toBe("The change must be a whole number like -2 or +5");
    },
  );

  it.each(["9007199254740992", "-9007199254740992", "99999999999999999999"])(
    "%j is too large",
    (text) => {
      expect(err(text)).toBe("The change is too large");
    },
  );
});

describe("checkChange (remaining 4, purchased 10)", () => {
  const check = (text: string, category: Category | null) => {
    const r = checkChange(text, category, 4, 10);
    return r.ok ? r.value : r.error;
  };

  it("Other accepts both signs and the bounds", () => {
    expect(check("-4", "other")).toBe(-4);
    expect(check("+6", "other")).toBe(6);
    expect(check("-5", "other")).toBe(
      "Cannot remove 5: only 4 left in this batch",
    );
    expect(check("+7", "other")).toBe(
      "Cannot add 7: this batch can hold at most 6 more (purchased 10)",
    );
  });

  it("Found must increase; no sign means plus", () => {
    expect(check("5", "found")).toBe(5);
    expect(check("-3", "found")).toBe(
      "Found stock must be an increase: enter +3",
    );
  });

  it("Damaged and Missing must decrease", () => {
    expect(check("-2", "damaged")).toBe(-2);
    expect(check("-2", "missing")).toBe(-2);
    for (const c of ["damaged", "missing"] as const) {
      expect(check("+3", c)).toBe(
        "Damaged or missing stock must be a decrease: enter -3",
      );
      expect(check("3", c)).toBe(
        "Damaged or missing stock must be a decrease: enter -3",
      );
    }
  });

  it("the sign rule comes before the range rule", () => {
    expect(check("-9", "found")).toBe(
      "Found stock must be an increase: enter +9",
    );
    expect(check("9", "damaged")).toBe(
      "Damaged or missing stock must be a decrease: enter -9",
    );
  });

  it("without a category only the category-free rules run", () => {
    expect(check("-2", null)).toBe(-2);
    expect(check("x", null)).toBe(
      "The change must be a whole number like -2 or +5",
    );
  });

  it("a full batch cannot take any increase", () => {
    expect(checkChange("+1", "other", 10, 10)).toEqual({
      ok: false,
      error: "Cannot add 1: this batch can hold at most 0 more (purchased 10)",
    });
  });

  it("huge numbers are compared exactly", () => {
    expect(
      checkChange(
        "9007199254740991",
        "found",
        9007199254740990,
        9007199254740991,
      ),
    ).toEqual({
      ok: false,
      error:
        "Cannot add 9007199254740991: this batch can hold at most 1 more (purchased 9007199254740991)",
    });
  });
});

describe("validateAdjustment", () => {
  it("reports every error at once, per field", () => {
    const v = validateAdjustment(
      { category: null, change: "", reason: "   " },
      4,
      10,
    );
    expect(v.errors).toEqual({
      category: "Choose a category",
      change: "Enter the change, for example -2 or +5",
      reason: "Enter a reason",
    });
    expect(v.value).toBeNull();
  });

  it("a valid form has no error and a trimmed reason", () => {
    const v = validateAdjustment(
      { category: "damaged", change: "-2", reason: "  broken  " },
      4,
      10,
    );
    expect(v.errors).toEqual({});
    expect(v.value).toBe(-2);
    expect(v.reason).toBe("broken");
  });
});
