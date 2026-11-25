import { describe, expect, it } from "vitest";
import {
  barPercents,
  bucketLabel,
  checkRange,
  currentMonth,
  formatMargin,
  itemOversold,
  oversoldNotice,
  parseChart,
  parseItems,
  parseTotals,
  sortItems,
  type ItemRow,
  type ReportRow,
} from "./model";

// The vectors of the model tests in apps/mobile/src/admin/reports/reports.test.tsx.

describe("currentMonth", () => {
  it("is the UTC month whatever the browser zone is", () => {
    expect(currentMonth(new Date("2026-11-30T23:30:00Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(currentMonth(new Date("2026-12-01T00:00:00Z"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(currentMonth(new Date("2028-02-10T00:00:00Z")).to).toBe(
      "2028-02-29",
    );
  });
});

describe("checkRange", () => {
  it("accepts a month, one day and exactly 1000 days", () => {
    expect(checkRange("2026-11-01", "2026-11-30").range).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(checkRange("2026-11-05", "2026-11-05").range).not.toBeNull();
    // 2026-01-01 + 999 days = 2028-09-26
    expect(checkRange("2026-01-01", "2028-09-26").range).not.toBeNull();
    expect(checkRange("2026-01-01", "2028-09-27")).toMatchObject({
      range: null,
      toError: "Choose at most 1000 days",
    });
  });

  it("has the error texts", () => {
    const F = "Enter the date as YYYY-MM-DD";
    expect(checkRange("", "2026-11-30")).toMatchObject({ fromError: F });
    expect(checkRange("2026-11-01", "")).toMatchObject({ toError: F });
    expect(checkRange("2026-02-30", "2026-11-30")).toMatchObject({
      fromError: F,
    });
    expect(checkRange("2026-11-30", "2026-11-01")).toMatchObject({
      range: null,
      toError: "The end date is before the start date",
    });
    const B = "Dates must be between 2000-01-01 and 2100-12-31";
    expect(checkRange("1999-12-31", "2000-01-02")).toMatchObject({
      range: null,
      fromError: B,
    });
    expect(checkRange("2100-12-30", "2101-01-01")).toMatchObject({
      range: null,
      toError: B,
    });
    expect(checkRange("2000-01-01", "2000-01-01").range).not.toBeNull();
    expect(checkRange("2100-12-31", "2100-12-31").range).not.toBeNull();
  });
});

describe("display helpers", () => {
  it("formatMargin shows one decimal", () => {
    expect(formatMargin(35.6)).toBe("35.6%");
    expect(formatMargin(55)).toBe("55.0%");
    expect(formatMargin(0)).toBe("0.0%");
    expect(formatMargin(-12.5)).toBe("-12.5%");
  });

  it("oversoldNotice for 3, 1, 0 and -2", () => {
    expect(oversoldNotice(3)).toBe(
      "Figures are incomplete: 3 units were sold with no recorded cost. Their cost is not in COGS or profit",
    );
    expect(oversoldNotice(1)).toBe(
      "Figures are incomplete: 1 unit was sold with no recorded cost. Their cost is not in COGS or profit",
    );
    expect(oversoldNotice(0)).toBeNull();
    expect(oversoldNotice(-2)).toBeNull();
  });

  it("itemOversold says unit for 1 and units otherwise", () => {
    expect(itemOversold(1)).toBe(
      "Cost incomplete: 1 unit sold with no recorded cost",
    );
    expect(itemOversold(4)).toBe(
      "Cost incomplete: 4 units sold with no recorded cost",
    );
  });

  it("bucketLabel", () => {
    const r = {
      periodStart: "2026-11-02",
      periodEnd: "2026-11-08",
    } as ReportRow;
    expect(bucketLabel("day", r)).toBe("2026-11-02");
    expect(bucketLabel("week", r)).toBe("2026-11-02 to 2026-11-08");
    expect(bucketLabel("month", r)).toBe("2026-11");
  });

  it("barPercents: share of the largest absolute value, no NaN when all 0", () => {
    const r = (revenue: number, grossProfit: number) =>
      ({ revenue, grossProfit }) as ReportRow;
    expect(barPercents([r(1800, 560), r(0, -900)])).toEqual([
      [100, 31],
      [0, 50],
    ]);
    expect(barPercents([r(0, 0)])).toEqual([[0, 0]]);
    expect(barPercents([r(1, 100000)])).toEqual([[1, 100]]);
    expect(barPercents([])).toEqual([]);
  });

  it("sortItems: highest first, ties keep the server order, negatives last", () => {
    const i = (id: string, p: number, m: number) =>
      ({ id, grossProfit: p, marginPercent: m }) as ItemRow;
    const items = [i("a", 0, 0), i("b", 5, 10), i("c", 5, 20), i("d", -3, -1)];
    const ids = (mode: "default" | "profit" | "margin") =>
      sortItems(items, mode).map((x) => x.id);
    expect(ids("default")).toEqual(["a", "b", "c", "d"]);
    expect(ids("profit")).toEqual(["b", "c", "a", "d"]);
    expect(ids("margin")).toEqual(["c", "b", "a", "d"]);
  });
});

describe("parsing the answers", () => {
  const row = (o: object = {}) => ({
    period_start: "2026-11-01",
    period_end: "2026-11-30",
    refunds: 60,
    revenue: 1940,
    revenue_cash: 1200,
    revenue_card: 540,
    revenue_mobile_money: 200,
    cogs: 1250,
    gross_profit: 690,
    margin_percent: 35.6,
    oversold_units: 0,
    shrinkage_damaged: 200,
    shrinkage_missing: 120,
    shrinkage_found: -100,
    shrinkage_other: 120,
    shrinkage: 340,
    profit_after_shrinkage: 350,
    ...o,
  });

  it("reads the totals row and keeps cogs of an item", () => {
    expect(parseTotals(JSON.stringify([row()]))).toMatchObject({
      revenue: 1940,
      cogs: 1250,
      marginPercent: 35.6,
    });
    expect(
      parseItems(
        JSON.stringify([
          {
            item_id: "i",
            item_name: "Rice",
            item_unit: "bag",
            item_active: true,
            quantity_sold: 2.5,
            revenue: 100,
            cogs: 60,
            gross_profit: 40,
            margin_percent: 40,
            oversold_units: 0,
            shrinkage_damaged: 200,
            shrinkage_missing: 120,
            shrinkage_found: -100,
            shrinkage_other: 120,
            shrinkage: 340,
            profit_after_shrinkage: -300,
          },
        ]),
      )[0],
    ).toMatchObject({
      cogs: 60,
      quantitySold: 2.5,
      shrinkageFound: -100,
      shrinkage: 340,
      profitAfterShrinkage: -300,
    });
  });

  const SHRINKAGE_KEYS = [
    "shrinkage_damaged",
    "shrinkage_missing",
    "shrinkage_found",
    "shrinkage_other",
    "shrinkage",
    "profit_after_shrinkage",
  ];

  it("reads the six shrinkage columns of a totals row", () => {
    expect(parseTotals(JSON.stringify([row()]))).toMatchObject({
      shrinkageDamaged: 200,
      shrinkageMissing: 120,
      shrinkageFound: -100,
      shrinkageOther: 120,
      shrinkage: 340,
      profitAfterShrinkage: 350,
    });
    expect(parseChart(JSON.stringify([row()]))[0]).toMatchObject({
      shrinkage: 340,
    });
  });

  it.each(SHRINKAGE_KEYS)("an answer without %s is unreadable", (key) => {
    const rest = { ...row() } as Record<string, unknown>;
    delete rest[key];
    expect(() => parseTotals(JSON.stringify([rest]))).toThrow();
    expect(() => parseChart(JSON.stringify([rest]))).toThrow();
  });

  it.each(SHRINKAGE_KEYS)("a fractional %s is unreadable", (key) => {
    expect(() => parseTotals(JSON.stringify([row({ [key]: 1.5 })]))).toThrow();
    expect(() => parseChart(JSON.stringify([row({ [key]: "1" })]))).toThrow();
  });

  it.each([
    ["null", null],
    ["a string", "100"],
    ["a fraction", 1.5],
  ])("a money value that is %s makes the answer unreadable", (_n, v) => {
    expect(() => parseTotals(JSON.stringify([row({ revenue: v })]))).toThrow();
    expect(() => parseChart(JSON.stringify([row({ cogs: v })]))).toThrow();
  });

  it("totals must be exactly one row", () => {
    expect(() => parseTotals("[]")).toThrow();
    expect(() => parseTotals(JSON.stringify([row(), row()]))).toThrow();
  });
});
