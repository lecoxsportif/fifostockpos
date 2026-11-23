import { describe, expect, it } from "vitest";
import { raw, toCsv } from "./csv";
import { ghsPlain } from "./money/plain";
import { parseCsv } from "./test/csv-parse";

describe("toCsv", () => {
  it("writes a header and rows with CRLF after every line, the last too", () => {
    expect(
      toCsv(
        ["a", "b"],
        [
          ["x", 1],
          ["y", 2],
        ],
      ),
    ).toBe("a,b\r\nx,1\r\ny,2\r\n");
  });

  it("an empty result is the header row only (one line)", () => {
    const text = toCsv(["name", "unit"], []);
    expect(text).toBe("name,unit\r\n");
    expect(text.split("\r\n")).toHaveLength(2);
  });

  it("quotes a field with a comma, a quote, a CR or an LF and doubles quotes", () => {
    expect(toCsv(["n"], [['Rice, "Premium" 50kg']])).toBe(
      'n\r\n"Rice, ""Premium"" 50kg"\r\n',
    );
    expect(toCsv(["n"], [["a\nb"], ["a\rb"], ["plain"]])).toBe(
      'n\r\n"a\nb"\r\n"a\rb"\r\nplain\r\n',
    );
  });

  it("a name with a line break stays one field when read again", () => {
    const names = ['Rice, "Premium" 50kg', "two\nlines", "cr\r\nlf", "Tomaté"];
    const back = parseCsv(
      toCsv(
        ["name"],
        names.map((n) => [n]),
      ),
    );
    expect(back).toEqual([["name"], ...names.map((n) => [n])]);
  });

  it.each(["=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx"])(
    "guards the text cell %j with a leading apostrophe",
    (name) => {
      const [, row] = parseCsv(toCsv(["name"], [[name]]));
      expect(row).toEqual([`'${name}`]);
    },
  );

  it("does not guard text that only contains a formula character", () => {
    expect(toCsv(["n"], [["a=b"], ["50kg-bag"]])).toBe(
      "n\r\na=b\r\n50kg-bag\r\n",
    );
  });

  it("never changes a number, a boolean or a raw cell", () => {
    expect(
      toCsv(
        ["a", "b", "c", "d", "e"],
        [[-1400, 0, false, raw("-14.00"), true]],
      ),
    ).toBe("a,b,c,d,e\r\n-1400,0,false,-14.00,true\r\n");
  });

  it("does not guard the header", () => {
    expect(toCsv(["-x"], [])).toBe("-x\r\n");
  });

  it("keeps non-ASCII text, which a Blob writes as UTF-8 without a BOM", () => {
    const text = toCsv(["name"], [["Tomaté"]]);
    expect(text).toContain("Tomaté");
    const bytes = new TextEncoder().encode(text);
    expect(Array.from(bytes.slice(0, 4))).toEqual(
      Array.from(new TextEncoder().encode("name")),
    );
    // é is two bytes in UTF-8
    expect(Array.from(bytes)).toContain(0xc3);
  });
});

describe("ghsPlain", () => {
  it.each([
    [1940, "19.40"],
    [0, "0.00"],
    [1250, "12.50"],
    [-1400, "-14.00"],
    [-5, "-0.05"],
    [5, "0.05"],
    [100, "1.00"],
    [123456789, "1234567.89"],
  ])("%d is %s", (pesewas, text) => {
    expect(ghsPlain(pesewas)).toBe(text);
  });
});
