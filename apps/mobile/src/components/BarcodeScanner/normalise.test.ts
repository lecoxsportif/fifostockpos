import {
  barcodeTypesFor,
  expandUpcE,
  hasValidCheckDigit,
  interpretScan,
  type ScannerFormat,
} from "./normalise";

const ALL: ScannerFormat[] = ["ean-13", "ean-8", "upc-a", "upc-e", "code-128"];

describe("check digit fixtures", () => {
  it.each([
    ["ean13", "4006381333931", "ean-13", true],
    ["ean13", "4006381333932", "ean-13", false],
    ["ean8", "96385074", "ean-8", true],
    ["ean8", "96385075", "ean-8", false],
    ["upc_a", "036000291452", "upc-a", true],
    ["upc_a", "036000291453", "upc-a", false],
    ["upc_e", "01234565", "upc-e", true],
    ["upc_e", "01234566", "upc-e", false],
  ])("%s %s", (type, data, format, ok) => {
    expect(interpretScan(type, data, ALL)).toEqual(
      ok ? { value: data, format } : null,
    );
  });

  it("hasValidCheckDigit rejects non-digits", () => {
    expect(hasValidCheckDigit("40063813339a1")).toBe(false);
  });

  it("expands UPC-E to UPC-A", () => {
    expect(expandUpcE("01234565")).toBe("012345000065");
  });
});

describe("shape", () => {
  it("rejects wrong length and non-digits", () => {
    expect(interpretScan("ean13", "400638133393", ["ean-13"])).toBeNull();
    expect(interpretScan("ean13", "40063813339311", ["ean-13"])).toBeNull();
    expect(interpretScan("ean8", "9638507x", ["ean-8"])).toBeNull();
    expect(interpretScan("upc_a", "03600029145", ["upc-a"])).toBeNull();
    expect(interpretScan("upc_e", "0123456", ["upc-e"])).toBeNull();
  });

  it("delivers code-128 exactly as reported and rejects empty", () => {
    expect(interpretScan("code128", " Ab-12 ", ["code-128"])).toEqual({
      value: " Ab-12 ",
      format: "code-128",
    });
    expect(interpretScan("code128", "", ["code-128"])).toBeNull();
  });

  it("ignores unsupported and unknown types and unrequested formats", () => {
    for (const t of [
      "qr",
      "pdf417",
      "code39",
      "aztec",
      "datamatrix",
      "itf14",
      "codabar",
      "code93",
      "nope",
    ])
      expect(interpretScan(t, "4006381333931", ALL)).toBeNull();
    expect(interpretScan("ean8", "96385074", ["ean-13"])).toBeNull();
  });
});

describe("UPC-A normalisation", () => {
  it("maps a leading-0 EAN-13 to UPC-A when upc-a is requested", () => {
    expect(interpretScan("ean13", "0036000291452", ["upc-a"])).toEqual({
      value: "036000291452",
      format: "upc-a",
    });
  });
  it("delivers a reported upc_a as is", () => {
    expect(interpretScan("upc_a", "036000291452", ["upc-a"])).toEqual({
      value: "036000291452",
      format: "upc-a",
    });
  });
  it("keeps the EAN-13 when upc-a is not requested, and ignores upc_a", () => {
    expect(interpretScan("ean13", "0036000291452", ["ean-13"])).toEqual({
      value: "0036000291452",
      format: "ean-13",
    });
    expect(interpretScan("upc_a", "036000291452", ["ean-13"])).toBeNull();
  });
  it("never turns an EAN-13 without leading 0 into UPC-A", () => {
    expect(interpretScan("ean13", "4006381333931", ["upc-a"])).toBeNull();
    expect(
      interpretScan("ean13", "4006381333931", ["upc-a", "ean-13"]),
    ).toEqual({
      value: "4006381333931",
      format: "ean-13",
    });
  });
  it("does not normalise a bad check digit", () => {
    expect(interpretScan("ean13", "0036000291453", ["upc-a"])).toBeNull();
  });
});

describe("barcodeTypesFor", () => {
  it("maps formats and adds ean13 for upc-a", () => {
    expect(barcodeTypesFor(["code-128"])).toEqual(["code128"]);
    expect([...barcodeTypesFor(["upc-a"])].sort()).toEqual(["ean13", "upc_a"]);
    expect([...barcodeTypesFor(ALL)].sort()).toEqual([
      "code128",
      "ean13",
      "ean8",
      "upc_a",
      "upc_e",
    ]);
  });
});
