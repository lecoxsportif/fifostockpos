import { formatGhs } from "../money/ghs";

export const DATE_FORMAT_ERROR = "Enter the date as YYYY-MM-DD";
export const DATE_ORDER_ERROR = "The end date is before the start date";

/** A real calendar day typed as `YYYY-MM-DD`. */
export function isRealDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
  );
}

export const REPORT_RPC = "admin_profit_report";
export const ITEMS_RPC = "admin_profit_report_items";

export type Period = "day" | "week" | "month";
export const PERIODS: Array<{ value: Period; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

export type SortMode = "default" | "profit" | "margin";
export const SORTS: Array<{ value: SortMode; label: string }> = [
  { value: "default", label: "Default order" },
  { value: "profit", label: "Sort by profit" },
  { value: "margin", label: "Sort by margin" },
];

export const MIN_DAY = "2000-01-01";
export const MAX_DAY = "2100-12-31";
export const MAX_DAYS = 1000;
export const DATE_BOUNDS_ERROR = `Dates must be between ${MIN_DAY} and ${MAX_DAY}`;
export const DATE_LENGTH_ERROR = `Choose at most ${MAX_DAYS} days`;

export interface Range {
  from: string;
  to: string;
}

// ---- dates -----------------------------------------------------------------

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const day = (d: Date) =>
  `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/**
 * The first and last day of the current month. Ghana is UTC+0 all year, so "today" is the
 * UTC date of the clock, never the phone's local date.
 */
export function currentMonth(now: Date = new Date()): Range {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    from: day(new Date(Date.UTC(y, m, 1))),
    to: day(new Date(Date.UTC(y, m + 1, 0))),
  };
}

/** Days from `from` to `to` inclusive, both real `YYYY-MM-DD` days. */
function daysBetween(from: string, to: string): number {
  const ms = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y as number, (m as number) - 1, d as number);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000) + 1;
}

export interface RangeCheck {
  fromError: string | null;
  toError: string | null;
  /** The range to ask for; null when an error shows. */
  range: Range | null;
}

/** Both fields are required; every error blocks the request. */
export function checkRange(fromText: string, toText: string): RangeCheck {
  const from = fromText.trim();
  const to = toText.trim();
  let fromError = isRealDay(from) ? null : DATE_FORMAT_ERROR;
  let toError = isRealDay(to) ? null : DATE_FORMAT_ERROR;
  if (!fromError && !toError) {
    // Fixed-width `YYYY-MM-DD` strings compare as dates.
    if (from < MIN_DAY || from > MAX_DAY) fromError = DATE_BOUNDS_ERROR;
    if (to < MIN_DAY || to > MAX_DAY) toError = DATE_BOUNDS_ERROR;
    if (!fromError && !toError) {
      if (to < from) toError = DATE_ORDER_ERROR;
      else if (daysBetween(from, to) > MAX_DAYS) toError = DATE_LENGTH_ERROR;
    }
  }
  return {
    fromError,
    toError,
    range: fromError || toError ? null : { from, to },
  };
}

// ---- answers ---------------------------------------------------------------

export interface ReportRow {
  periodStart: string;
  periodEnd: string;
  revenue: number;
  refunds: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  oversoldUnits: number;
  cash: number;
  card: number;
  mobileMoney: number;
  shrinkageDamaged: number;
  shrinkageMissing: number;
  shrinkageFound: number;
  shrinkageOther: number;
  shrinkage: number;
  profitAfterShrinkage: number;
}

export interface ItemRow {
  id: string;
  name: string;
  unit: string;
  active: boolean;
  quantitySold: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  oversoldUnits: number;
  shrinkageDamaged: number;
  shrinkageMissing: number;
  shrinkageFound: number;
  shrinkageOther: number;
  shrinkage: number;
  profitAfterShrinkage: number;
}

export interface Report {
  totals: ReportRow;
  chart: ReportRow[];
  items: ItemRow[];
}

export class ReportParseError extends Error {}

const fail = (): never => {
  throw new ReportParseError("unreadable report");
};

type Raw = Record<string, unknown>;

function rows(body: string): Raw[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return fail();
  }
  if (!Array.isArray(parsed)) return fail();
  for (const r of parsed)
    if (typeof r !== "object" || r === null || Array.isArray(r)) fail();
  return parsed as Raw[];
}

/** A whole number of pesewas: anything else makes the whole answer unreadable. */
function pesewas(r: Raw, key: string): number {
  const v = r[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) return fail();
  return v;
}
function finite(r: Raw, key: string): number {
  const v = r[key];
  if (typeof v !== "number" || !Number.isFinite(v)) return fail();
  return v;
}
function str(r: Raw, key: string): string {
  const v = r[key];
  if (typeof v !== "string") return fail();
  return v;
}
function dayText(r: Raw, key: string): string {
  const v = str(r, key);
  if (!isRealDay(v)) return fail();
  return v;
}

/** The six shrinkage columns (#60): whole pesewas, so a missing or fractional one fails. */
function shrinkage(r: Raw) {
  return {
    shrinkageDamaged: pesewas(r, "shrinkage_damaged"),
    shrinkageMissing: pesewas(r, "shrinkage_missing"),
    shrinkageFound: pesewas(r, "shrinkage_found"),
    shrinkageOther: pesewas(r, "shrinkage_other"),
    shrinkage: pesewas(r, "shrinkage"),
    profitAfterShrinkage: pesewas(r, "profit_after_shrinkage"),
  };
}

function reportRow(r: Raw): ReportRow {
  return {
    periodStart: dayText(r, "period_start"),
    periodEnd: dayText(r, "period_end"),
    revenue: pesewas(r, "revenue"),
    refunds: pesewas(r, "refunds"),
    cogs: pesewas(r, "cogs"),
    grossProfit: pesewas(r, "gross_profit"),
    marginPercent: finite(r, "margin_percent"),
    oversoldUnits: finite(r, "oversold_units"),
    cash: pesewas(r, "revenue_cash"),
    card: pesewas(r, "revenue_card"),
    mobileMoney: pesewas(r, "revenue_mobile_money"),
    ...shrinkage(r),
  };
}

/** The `range` answer is exactly one row. */
export function parseTotals(body: string): ReportRow {
  const all = rows(body);
  if (all.length !== 1) return fail();
  return reportRow(all[0] as Raw);
}

export function parseChart(body: string): ReportRow[] {
  return rows(body).map(reportRow);
}

export function parseItems(body: string): ItemRow[] {
  return rows(body).map((r) => {
    const active = r["item_active"];
    if (typeof active !== "boolean") return fail();
    return {
      id: str(r, "item_id"),
      name: str(r, "item_name"),
      unit: str(r, "item_unit"),
      active,
      quantitySold: finite(r, "quantity_sold"),
      revenue: pesewas(r, "revenue"),
      cogs: pesewas(r, "cogs"),
      grossProfit: pesewas(r, "gross_profit"),
      marginPercent: finite(r, "margin_percent"),
      oversoldUnits: finite(r, "oversold_units"),
      ...shrinkage(r),
    };
  });
}

// ---- display ---------------------------------------------------------------

/** The server's `margin_percent` with one decimal: `35.6%`, `55.0%`. */
export function formatMargin(percent: number): string {
  const t = percent.toFixed(1);
  return `${t === "-0.0" ? "0.0" : t}%`;
}

export function bucketLabel(period: Period, r: ReportRow): string {
  if (period === "day") return r.periodStart;
  if (period === "month") return r.periodStart.slice(0, 7);
  return `${r.periodStart} to ${r.periodEnd}`;
}

export function oversoldNotice(units: number): string | null {
  if (!(units > 0)) return null;
  return `Figures are incomplete: ${units} ${units === 1 ? "unit was" : "units were"} sold with no recorded cost. Their cost is not in COGS or profit`;
}

export const itemOversold = (units: number) =>
  `Cost incomplete: ${units} ${units === 1 ? "unit" : "units"} sold with no recorded cost`;

/** The row as one sentence for screen readers. */
export function chartLabel(period: Period, r: ReportRow): string {
  return `${bucketLabel(period, r)}: revenue ${formatGhs(r.revenue)}, gross profit ${formatGhs(r.grossProfit)}`;
}

/**
 * Bar length as an integer percent of the largest absolute value in the chart. The only
 * arithmetic on a figure, and it only sets a width: 0 gives no bar, anything else at least 1.
 */
export function barPercents(chart: ReportRow[]): Array<[number, number]> {
  let max = 0;
  for (const r of chart)
    max = Math.max(max, Math.abs(r.revenue), Math.abs(r.grossProfit));
  const pct = (v: number) =>
    v === 0 || max === 0
      ? 0
      : Math.min(100, Math.max(1, Math.round((Math.abs(v) * 100) / max)));
  return chart.map((r) => [pct(r.revenue), pct(r.grossProfit)]);
}

/** Highest first; ties keep the server order. */
export function sortItems(items: ItemRow[], mode: SortMode): ItemRow[] {
  if (mode === "default") return items;
  const key = (i: ItemRow) =>
    mode === "profit" ? i.grossProfit : i.marginPercent;
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => key(b.item) - key(a.item) || a.index - b.index)
    .map((x) => x.item);
}
