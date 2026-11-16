export const CATEGORIES = ["damaged", "missing", "found", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  damaged: "Damaged",
  missing: "Missing",
  found: "Found",
  other: "Other",
};

const MAX = 9007199254740991n;

export const CHANGE_ERRORS = {
  empty: "Enter the change, for example -2 or +5",
  format: "The change must be a whole number like -2 or +5",
  zero: "The change cannot be 0",
  large: "The change is too large",
} as const;

export type ParsedChange =
  | {
      ok: true;
      value: number;
      size: string;
      negative: boolean;
      signed: boolean;
    }
  | { ok: false; error: string };

/** Text with an optional + or -, then digits only. The size is checked as a BigInt, never as a Number. */
export function parseChange(text: string): ParsedChange {
  const t = text.trim();
  if (t === "") return { ok: false, error: CHANGE_ERRORS.empty };
  const m = /^([+-]?)([0-9]+)$/.exec(t);
  if (!m) return { ok: false, error: CHANGE_ERRORS.format };
  const size = BigInt(m[2]!);
  if (size === 0n) return { ok: false, error: CHANGE_ERRORS.zero };
  if (size > MAX) return { ok: false, error: CHANGE_ERRORS.large };
  const negative = m[1] === "-";
  return {
    ok: true,
    value: negative ? -Number(size) : Number(size),
    size: size.toString(),
    negative,
    signed: m[1] !== "",
  };
}

export type ChangeCheck =
  { ok: true; value: number } | { ok: false; error: string };

/**
 * The checks of the Change field in the order of the issue. `category` null skips the
 * category and sign rule (the Category field reports its own error).
 */
export function checkChange(
  text: string,
  category: Category | null,
  remaining: number,
  purchased: number,
): ChangeCheck {
  const p = parseChange(text);
  if (!p.ok) return p;
  if (category === "found" && p.negative)
    return {
      ok: false,
      error: `Found stock must be an increase: enter +${p.size}`,
    };
  if ((category === "damaged" || category === "missing") && !p.negative)
    return {
      ok: false,
      error: `Damaged or missing stock must be a decrease: enter -${p.size}`,
    };
  const rem = BigInt(remaining);
  const size = BigInt(p.size);
  const result = rem + (p.negative ? -size : size);
  if (result < 0n)
    return {
      ok: false,
      error: `Cannot remove ${p.size}: only ${remaining} left in this batch`,
    };
  if (result > BigInt(purchased)) {
    const room = BigInt(purchased) - rem;
    return {
      ok: false,
      error: `Cannot add ${p.size}: this batch can hold at most ${(room < 0n ? 0n : room).toString()} more (purchased ${purchased})`,
    };
  }
  return { ok: true, value: p.value };
}

export interface FormErrors {
  category?: string;
  change?: string;
  reason?: string;
}

export interface FormFields {
  category: Category | null;
  change: string;
  reason: string;
}

/** Every error of the form at once, and the checked change when it is valid. */
export function validateAdjustment(
  f: FormFields,
  remaining: number,
  purchased: number,
): { errors: FormErrors; value: number | null; reason: string } {
  const errors: FormErrors = {};
  if (f.category === null) errors.category = "Choose a category";
  const c = checkChange(f.change, f.category, remaining, purchased);
  if (!c.ok) errors.change = c.error;
  const reason = f.reason.trim();
  if (reason === "") errors.reason = "Enter a reason";
  return { errors, value: c.ok ? c.value : null, reason };
}
