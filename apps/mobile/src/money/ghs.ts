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

/** The error texts for what the amount is called; "unit cost" gives `GHS_ERRORS`. */
function errorsFor(subject: string) {
  const capital = subject.charAt(0).toUpperCase() + subject.slice(1);
  return {
    empty: `Enter the ${subject}`,
    zero: `${capital} must be more than 0`,
    decimals: GHS_ERRORS.decimals,
    comma: GHS_ERRORS.comma,
    large: `${capital} is too large`,
    format: `Enter the ${subject} as a number, for example 12.50`,
  };
}

/**
 * `subject` only words the error texts, for example "total paid" (#29).
 * `allowZero` accepts 0 (an empty drawer, #34); it is off by default.
 */
export function parseGhs(
  input: string,
  subject = "unit cost",
  options: { allowZero?: boolean } = {},
): ParseGhsResult {
  const errors = subject === "unit cost" ? GHS_ERRORS : errorsFor(subject);
  const text = input.trim();
  if (text === "") return fail(errors.empty);
  if (text.includes(",")) return fail(errors.comma);
  const match = /^([0-9]*)(?:\.([0-9]*))?$/.exec(text);
  if (!match) return fail(errors.format);
  const whole = match[1] ?? "";
  const fraction = match[2] ?? "";
  if (whole === "" && fraction === "") return fail(errors.format);
  if (fraction.length > 2) return fail(errors.decimals);
  const total =
    BigInt(whole === "" ? "0" : whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (total === 0n && options.allowZero !== true) return fail(errors.zero);
  if (total > MAX_BIG) return fail(errors.large);
  return { ok: true, pesewas: Number(total) };
}

/** `1250` becomes `GHS 12.50`, `-5` becomes `-GHS 0.05`: two decimals, no thousands separators. */
export function formatGhs(pesewas: number): string {
  const value = BigInt(pesewas);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}GHS ${whole}.${fraction}`;
}
