process.env.TZ = "UTC";

import {
  REASON_PREVIEW_CHARS,
  formatDate,
  formatQuantity,
  parseTimestamp,
  reasonView,
} from "./format";

describe("formatDate", () => {
  it.each([
    ["2026-11-14T10:05:00.000Z", "14 Nov 2026, 10:05"],
    ["2026-11-14 10:05:00+00", "14 Nov 2026, 10:05"],
    ["2026-01-02T00:07:00.000Z", "2 Jan 2026, 00:07"],
    ["not a date", "Date unknown"],
    ["2026-02-31T10:00:00Z", "Date unknown"],
    ["", "Date unknown"],
  ])("%s gives %s", (text, expected) => {
    expect(formatDate(text)).toBe(expected);
  });

  it("reads a zone offset", () => {
    expect(parseTimestamp("2026-11-14 12:05:00+02")).toBe(
      parseTimestamp("2026-11-14T10:05:00Z"),
    );
    expect(parseTimestamp("2026-11-14T10:05:00-01:30")).toBe(
      parseTimestamp("2026-11-14T11:35:00Z"),
    );
  });
});

describe("formatQuantity", () => {
  it.each([
    [1, "1"],
    [1234, "1,234"],
    [1000000, "1,000,000"],
    [9007199254740991, "9,007,199,254,740,991"],
  ])("%s gives %s", (n, expected) => {
    expect(formatQuantity(n)).toBe(expected);
  });
});

describe("reasonView", () => {
  it("cuts after the preview length and keeps the whole text", () => {
    const long = "a".repeat(REASON_PREVIEW_CHARS + 1);
    const v = reasonView(`  ${long}  `);
    expect(v.truncated).toBe(true);
    expect(v.preview).toBe(`${"a".repeat(REASON_PREVIEW_CHARS)}...`);
    expect(v.full).toBe(long);
  });
  it("keeps exactly the preview length whole, and names a blank reason", () => {
    expect(reasonView("b".repeat(REASON_PREVIEW_CHARS)).truncated).toBe(false);
    expect(reasonView(null).preview).toBe("No reason given.");
    expect(reasonView(" \n ").preview).toBe("No reason given.");
  });
});
