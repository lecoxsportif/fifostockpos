import { formatGhs } from "../../money/ghs";

export interface MarginInfo {
  /** `Margin per unit: GHS 2.50` or `Margin per unit: -GHS 2.50`. */
  perUnit: string;
  /** `Margin: 20.0%`: the margin as a share of the selling price. */
  percent: string;
  /** Set only when the price is below the cost. */
  warning: string | null;
}

/** BigInt only: no floating point touches money. `price` is at least 1. */
export function computeMargin(cost: number, price: number): MarginInfo {
  const c = BigInt(cost);
  const p = BigInt(price);
  const margin = p - c;
  const negative = margin < 0n;
  const abs = negative ? -margin : margin;
  // formatGhs is given the absolute value only: it does not handle negatives.
  const money = (v: bigint) => formatGhs(Number.parseInt(v.toString(), 10));
  // Half away from zero on the absolute value, then the sign is put back.
  const tenths = (2n * abs * 1000n + p) / (2n * p);
  const sign = negative && tenths > 0n ? "-" : "";
  return {
    perUnit: `Margin per unit: ${negative ? "-" : ""}${money(abs)}`,
    percent: `Margin: ${sign}${tenths / 10n}.${tenths % 10n}%`,
    warning: negative
      ? `Warning: this price is below the cost. You will lose ${money(abs)} on each unit.`
      : null,
  };
}
