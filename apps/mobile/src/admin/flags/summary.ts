import { formatGhs } from "../../money/ghs";

export const UNAVAILABLE = "Details unavailable";

type Obj = Record<string, unknown>;

export const asObject = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;

/** Whole pesewas only: `formatGhs` throws for anything else. */
const pesewas = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;

export const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** `GHS 12.00`, or null when the value is not a whole number of pesewas. */
export const money = (v: unknown): string | null => {
  const p = pesewas(v);
  return p === null ? null : formatGhs(p);
};

/** The amount without a sign, then `short` (negative) or `over` (positive). */
export function varianceText(v: unknown): string | null {
  const p = pesewas(v);
  if (p === null) return null;
  const amount = formatGhs(Math.abs(p));
  return p < 0 ? `${amount} short` : p > 0 ? `${amount} over` : amount;
}

const METHODS: Record<string, string> = {
  cash: "cash",
  card: "card",
  mobile_money: "mobile money",
};
export const methodLabel = (v: unknown): string | null =>
  typeof v === "string" ? (METHODS[v] ?? v.replace(/_/g, " ")) : null;

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

function gapPhrase(gap: unknown): string | null {
  if (typeof gap !== "number" || !Number.isFinite(gap)) return null;
  if (gap < 0) return "Photo time is in the future";
  const unit =
    gap < 3600
      ? plural(Math.floor(gap / 60), "minute")
      : gap < 86400
        ? plural(Math.floor(gap / 3600), "hour")
        : plural(Math.floor(gap / 86400), "day");
  return `Photo taken ${unit} before upload`;
}

function reasonPhrase(reason: unknown, d: Obj): string {
  if (reason === "duplicate_hash") return "Same photo as an earlier submission";
  if (reason === "time_gap") return gapPhrase(d.gap_seconds) ?? UNAVAILABLE;
  return UNAVAILABLE;
}

function priceVariance(d: Obj): string {
  const charged = money(d.charged_unit_price);
  const allocations = Array.isArray(d.allocations) ? d.allocations : null;
  const expected =
    allocations === null || allocations.length === 0
      ? null
      : allocations.map((a) => money(asObject(a)?.unit_price_expected));
  const parts: string[] = [];
  parts.push(charged === null ? UNAVAILABLE : `Charged ${charged}`);
  if (expected === null) parts.push(UNAVAILABLE);
  else
    for (const e of expected)
      parts.push(e === null ? UNAVAILABLE : `batch price ${e}`);
  return parts.join(", ");
}

function oversell(d: Obj): string {
  const n = count(d.missing_quantity);
  return n === null ? UNAVAILABLE : `Sold ${n} more than in stock`;
}

function refund(d: Obj): string {
  const quantity = count(d.quantity);
  const method = methodLabel(d.refund_method);
  const parts: string[] = [
    quantity === null || method === null
      ? UNAVAILABLE
      : `Refunded ${quantity} by ${method}`,
  ];
  const unreturned = count(d.unreturned_quantity);
  if (unreturned !== null && unreturned > 0)
    parts.push(`${unreturned} not returned to stock`);
  return parts.join(", ");
}

function cashVariance(d: Obj): string {
  const expected = money(d.expected_cash);
  const counted = money(d.counted_cash);
  const variance = varianceText(d.cash_variance);
  return [
    expected === null ? UNAVAILABLE : `Expected ${expected}`,
    counted === null ? UNAVAILABLE : `counted ${counted}`,
    variance === null ? UNAVAILABLE : `variance ${variance}`,
  ].join(", ");
}

function photoSuspect(d: Obj): string {
  const reasons = d.reasons;
  if (!Array.isArray(reasons) || reasons.length === 0) return UNAVAILABLE;
  return reasons.map((r) => reasonPhrase(r, d)).join("; ");
}

/** The one-line summary of a flag. Never throws, whatever `details` holds. */
export function summarize(type: string, details: unknown): string {
  const d = asObject(details);
  if (d === null) return UNAVAILABLE;
  switch (type) {
    case "price_variance":
      return priceVariance(d);
    case "oversell":
      return oversell(d);
    case "refund":
      return refund(d);
    case "cash_variance":
      return cashVariance(d);
    case "photo_suspect":
      return photoSuspect(d);
    default:
      return UNAVAILABLE;
  }
}
