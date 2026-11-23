import { describe, expect, it } from "vitest";
import { formatGhs, parseGhs } from "./ghs";

const ERR = {
  empty: "Enter the unit cost",
  zero: "Unit cost must be more than 0",
  decimals: "Use at most 2 decimal places",
  comma: "Do not use commas. Write 12.50",
  large: "Unit cost is too large",
  format: "Enter the unit cost as a number, for example 12.50",
};

describe("D3: parseGhs accepts", () => {
  it.each([
    ["12.50", 1250],
    ["12.5", 1250],
    ["12", 1200],
    ["12.", 1200],
    [".5", 50],
    ["0.5", 50],
    ["0.01", 1],
    ["1250.00", 125000],
    [" 12.50 ", 1250],
    ["007.5", 750],
    ["1.15", 115],
    ["4.35", 435],
    ["90071992547409.91", 9007199254740991],
  ])("%j -> %i", (input, pesewas) => {
    const result = parseGhs(input);
    expect(result).toEqual({ ok: true, pesewas });
    expect(Number.isInteger((result as { pesewas: number }).pesewas)).toBe(
      true,
    );
  });
});

describe("D3: parseGhs rejects", () => {
  it.each([
    ["", ERR.empty],
    ["   ", ERR.empty],
    ["0", ERR.zero],
    ["0.00", ERR.zero],
    ["0.", ERR.zero],
    [".0", ERR.zero],
    ["00", ERR.zero],
    ["12.505", ERR.decimals],
    ["1.005", ERR.decimals],
    ["12.500", ERR.decimals],
    ["1,250.00", ERR.comma],
    ["12,50", ERR.comma],
    ["1,5", ERR.comma],
    ["90071992547409.92", ERR.large],
    ["99999999999999999999", ERR.large],
    ["-5", ERR.format],
    ["+12", ERR.format],
    ["abc", ERR.format],
    [".", ERR.format],
    ["1e3", ERR.format],
    ["12.5.0", ERR.format],
    ["GHS 12", ERR.format],
    ["12 GHS", ERR.format],
    ["\u{20B5}12", ERR.format],
    ["1 250", ERR.format],
    ["NaN", ERR.format],
    ["Infinity", ERR.format],
    ["１２", ERR.format],
  ])("%j -> %s", (input, error) => {
    expect(parseGhs(input)).toEqual({ ok: false, error });
  });
});

describe("D5: formatGhs", () => {
  it.each([
    [1250, "GHS 12.50"],
    [125000, "GHS 1250.00"],
    [1, "GHS 0.01"],
    [0, "GHS 0.00"],
    [9007199254740991, "GHS 90071992547409.91"],
    [-1400, "-GHS 14.00"],
    [-870, "-GHS 8.70"],
    [-5, "-GHS 0.05"],
    [-150, "-GHS 1.50"],
    [-9007199254740991, "-GHS 90071992547409.91"],
  ])("%i -> %s", (pesewas, text) => {
    expect(formatGhs(pesewas)).toBe(text);
  });

  it("round trips 0 to 1000 pesewas and the large values", () => {
    for (let p = 1; p <= 1000; p++) {
      expect(parseGhs(formatGhs(p).replace("GHS ", ""))).toEqual({
        ok: true,
        pesewas: p,
      });
    }
    for (const p of [125000, 9007199254740991, 9007199254740990]) {
      expect(parseGhs(formatGhs(p).replace("GHS ", ""))).toEqual({
        ok: true,
        pesewas: p,
      });
    }
  });
});

describe("#29 D: parseGhs with the subject total paid", () => {
  const TOTAL = {
    empty: "Enter the total paid",
    zero: "Total paid must be more than 0",
    decimals: "Use at most 2 decimal places",
    comma: "Do not use commas. Write 12.50",
    large: "Total paid is too large",
    format: "Enter the total paid as a number, for example 12.50",
  };
  it.each([
    ["10.00", 1000],
    ["10", 1000],
    ["10.5", 1050],
    [".5", 50],
    ["0.01", 1],
    [" 1250.00 ", 125000],
    ["1.15", 115],
    ["90071992547409.91", 9007199254740991],
  ])("%j -> %i", (input, pesewas) => {
    expect(parseGhs(input, "total paid")).toEqual({ ok: true, pesewas });
  });
  it.each([
    ["", TOTAL.empty],
    ["   ", TOTAL.empty],
    ["0", TOTAL.zero],
    ["0.00", TOTAL.zero],
    [".0", TOTAL.zero],
    ["12.505", TOTAL.decimals],
    ["12.500", TOTAL.decimals],
    ["1,250.00", TOTAL.comma],
    ["12,50", TOTAL.comma],
    ["90071992547409.92", TOTAL.large],
    ["99999999999999999999", TOTAL.large],
    ["-5", TOTAL.format],
    ["+12", TOTAL.format],
    ["abc", TOTAL.format],
    [".", TOTAL.format],
    ["1e3", TOTAL.format],
    ["GHS 12", TOTAL.format],
    ["₵12", TOTAL.format],
    ["１２", TOTAL.format],
  ])("%j -> %s", (input, error) => {
    expect(parseGhs(input, "total paid")).toEqual({ ok: false, error });
  });
  it("the default subject keeps the unit cost texts", () => {
    expect(parseGhs("")).toEqual({ ok: false, error: "Enter the unit cost" });
    expect(parseGhs("0", "unit cost")).toEqual(parseGhs("0"));
  });
});

describe("parseGhs allowZero (#34)", () => {
  it.each(["0", "0.00", ".0", "0."])(
    "%j passes with allowZero and fails without",
    (input) => {
      expect(parseGhs(input, "opening float", { allowZero: true })).toEqual({
        ok: true,
        pesewas: 0,
      });
      expect(parseGhs(input)).toEqual({
        ok: false,
        error: "Unit cost must be more than 0",
      });
      expect(parseGhs(input, "unit cost", { allowZero: false })).toEqual(
        parseGhs(input),
      );
    },
  );
  it.each([
    "",
    "12",
    "12.5",
    ".5",
    "1.234",
    "1,5",
    "-5",
    "abc",
    ".",
    "90071992547409.91",
    "90071992547409.92",
  ])("%j gives the same result with and without it", (input) => {
    expect(parseGhs(input, "counted cash", { allowZero: true })).toEqual(
      parseGhs(input, "counted cash"),
    );
  });
  it("words the errors for the opening float and the counted cash", () => {
    const o = { allowZero: true };
    expect(parseGhs("", "opening float", o)).toEqual({
      ok: false,
      error: "Enter the opening float",
    });
    expect(parseGhs("x", "opening float", o)).toEqual({
      ok: false,
      error: "Enter the opening float as a number, for example 12.50",
    });
    expect(parseGhs("90071992547409.92", "opening float", o)).toEqual({
      ok: false,
      error: "Opening float is too large",
    });
    expect(parseGhs("", "counted cash", o)).toEqual({
      ok: false,
      error: "Enter the counted cash",
    });
    expect(parseGhs("x", "counted cash", o)).toEqual({
      ok: false,
      error: "Enter the counted cash as a number, for example 12.50",
    });
    expect(parseGhs("90071992547409.92", "counted cash", o)).toEqual({
      ok: false,
      error: "Counted cash is too large",
    });
    expect(parseGhs("0", "counted cash")).toEqual({
      ok: false,
      error: "Counted cash must be more than 0",
    });
  });
});
