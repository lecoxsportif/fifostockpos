/**
 * GHS text to integer pesewas and back. Strings and BigInt only: `1.15 * 100` is
 * `114.99999999999999`, so no floating-point maths touches money.
 */

export const MAX_PESEWAS = 9007199254740991;
const MAX_BIG = BigInt(MAX_PESEWAS);

export type ParseGhsResult =
  { ok: true; pesewas: number } | { ok: false; error: string };

export const GHS_ERRORS = {
  empty: "Enter the unit cost",
  zero: "Unit cost must be more than 0",
  decimals: "Use at most 2 decimal places",
  comma: "Do not use commas. Write 12.50",
  large: "Unit cost is too large",
  format: "Enter the unit cost as a number, for example 12.50",
} as const;

const fail = (error: string): ParseGhsResult => ({ ok: false, error });

export function parseGhs(input: string): ParseGhsResult {
  const text = input.trim();
  if (text === "") return fail(GHS_ERRORS.empty);
  if (text.includes(",")) return fail(GHS_ERRORS.comma);
  const match = /^([0-9]*)(?:\.([0-9]*))?$/.exec(text);
  if (!match) return fail(GHS_ERRORS.format);
  const whole = match[1] ?? "";
  const fraction = match[2] ?? "";
  if (whole === "" && fraction === "") return fail(GHS_ERRORS.format);
  if (fraction.length > 2) return fail(GHS_ERRORS.decimals);
  const total =
    BigInt(whole === "" ? "0" : whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (total === 0n) return fail(GHS_ERRORS.zero);
  if (total > MAX_BIG) return fail(GHS_ERRORS.large);
  return { ok: true, pesewas: Number(total) };
}

/** `1250` becomes `GHS 12.50`: two decimals, no thousands separators. */
export function formatGhs(pesewas: number): string {
  const value = BigInt(pesewas);
  const whole = value / 100n;
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `GHS ${whole}.${fraction}`;
}
