import { ItemSchema } from "@fifostockpos/shared";

export const NAME_MAX = 100;
export const UNIT_MAX = 30;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function checkName(input: string): Checked<string> {
  const text = input.trim();
  if (text === "") return { ok: false, error: "Enter the item name" };
  if (text.length > NAME_MAX)
    return { ok: false, error: "Item name must be 100 characters or fewer" };
  return { ok: true, value: text };
}

export function checkUnit(input: string): Checked<string> {
  const text = input.trim();
  if (text === "") return { ok: false, error: "Enter the unit" };
  if (text.length > UNIT_MAX)
    return { ok: false, error: "Unit must be 30 characters or fewer" };
  return { ok: true, value: text };
}

export const BARCODE_MAX = 64;
const MAX = BigInt(Number.MAX_SAFE_INTEGER);

type WholeName = "reorder threshold" | "target stock";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A whole number of 0 to 9007199254740991 from digits only; compared as BigInt, never Number. */
export function parseWholeNumber(
  input: string,
  name: WholeName,
): Checked<number> {
  const text = input.trim();
  if (text === "") return { ok: false, error: `Enter the ${name}` };
  if (!/^[0-9]+$/.test(text))
    return {
      ok: false,
      error: `${capital(name)} must be a whole number of 0 or more`,
    };
  if (BigInt(text) > MAX)
    return { ok: false, error: `${capital(name)} is too large` };
  return { ok: true, value: Number(text) };
}

/** Empty is allowed and means no barcode (value ""). */
export function checkBarcode(input: string): Checked<string> {
  const text = input.trim();
  if (/\s/.test(text))
    return { ok: false, error: "Barcode must not contain spaces" };
  if (text.length > BARCODE_MAX)
    return { ok: false, error: "Barcode must be 64 characters or fewer" };
  return { ok: true, value: text };
}

export interface FormValues {
  name: string;
  unit: string;
  barcode: string;
  reorderThreshold: string;
  targetStock: string;
}

export interface StoredItem {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  reorder_threshold: number;
  target_stock: number;
  active: boolean;
  /** The item this one was merged into (#58); null or missing when it is not retired. */
  merged_into?: string | null;
}

export type FieldName = keyof FormValues;
export type FieldErrors = Partial<Record<FieldName, string>>;

export interface Parsed {
  name: string;
  unit: string;
  barcode: string;
  reorderThreshold: number;
  targetStock: number;
}

/** The form text of a stored item (barcode null is an empty field). */
export function valuesOf(item: StoredItem): FormValues {
  return {
    name: item.name,
    unit: item.unit,
    barcode: item.barcode ?? "",
    reorderThreshold: String(item.reorder_threshold),
    targetStock: String(item.target_stock),
  };
}

export const EMPTY_VALUES: FormValues = {
  name: "",
  unit: "",
  barcode: "",
  reorderThreshold: "0",
  targetStock: "0",
};

export type Validation =
  { ok: true; parsed: Parsed } | { ok: false; errors: FieldErrors };

/**
 * Every field check at once. With `stored` (edit) a name, unit or barcode whose trimmed value is
 * unchanged is not re-checked against the UI-only limits; the number rules always run.
 */
export function validateForm(
  values: FormValues,
  stored?: StoredItem,
): Validation {
  const errors: FieldErrors = {};
  const unchanged = (v: string, s: string) =>
    stored !== undefined && v.trim() === s;

  let name = values.name.trim();
  if (!unchanged(values.name, stored?.name ?? "")) {
    const r = checkName(values.name);
    if (r.ok) name = r.value;
    else errors.name = r.error;
  }
  let unit = values.unit.trim();
  if (!unchanged(values.unit, stored?.unit ?? "")) {
    const r = checkUnit(values.unit);
    if (r.ok) unit = r.value;
    else errors.unit = r.error;
  }
  let barcode = values.barcode.trim();
  if (!unchanged(values.barcode, stored?.barcode ?? "")) {
    const r = checkBarcode(values.barcode);
    if (r.ok) barcode = r.value;
    else errors.barcode = r.error;
  }
  const reorder = parseWholeNumber(
    values.reorderThreshold,
    "reorder threshold",
  );
  if (!reorder.ok) errors.reorderThreshold = reorder.error;
  const target = parseWholeNumber(values.targetStock, "target stock");
  if (!target.ok) errors.targetStock = target.error;
  if (reorder.ok && target.ok && target.value < reorder.value)
    errors.targetStock = "Target stock must be at least the reorder threshold";

  if (Object.keys(errors).length > 0 || !reorder.ok || !target.ok)
    return { ok: false, errors };
  return {
    ok: true,
    parsed: {
      name,
      unit,
      barcode,
      reorderThreshold: reorder.value,
      targetStock: target.value,
    },
  };
}

/**
 * The final gate: the shared schema on the assembled item. On edit, a name or unit that is
 * unchanged from `stored` is a legacy value the form deliberately does not re-check, so it is
 * cut to the schema limit for this gate only; a new or changed value is checked as it is.
 */
export function passesItemSchema(
  id: string,
  p: Parsed,
  active: boolean,
  stored?: StoredItem,
): boolean {
  const name =
    stored !== undefined && p.name === stored.name
      ? p.name.slice(0, NAME_MAX)
      : p.name;
  const unit =
    stored !== undefined && p.unit === stored.unit
      ? p.unit.slice(0, UNIT_MAX)
      : p.unit;
  return ItemSchema.safeParse({
    id,
    name,
    barcode: p.barcode === "" ? undefined : p.barcode,
    unit,
    reorderThreshold: p.reorderThreshold,
    targetStock: p.targetStock,
    active,
  }).success;
}

/** Body of `POST items`: no `created_by`, no `barcode` when empty. */
export function buildCreateBody(id: string, p: Parsed) {
  return {
    id,
    name: p.name,
    unit: p.unit,
    ...(p.barcode === "" ? {} : { barcode: p.barcode }),
    reorder_threshold: p.reorderThreshold,
    target_stock: p.targetStock,
    active: true,
  };
}

/** Body of `PATCH items`: only the fields whose trimmed value differs from the stored one. */
export function buildPatchBody(
  stored: StoredItem,
  p: Parsed,
): Record<string, string | number | null> {
  const body: Record<string, string | number | null> = {};
  if (p.name !== stored.name) body.name = p.name;
  if (p.unit !== stored.unit) body.unit = p.unit;
  if (p.barcode !== (stored.barcode ?? ""))
    body.barcode = p.barcode === "" ? null : p.barcode;
  if (p.reorderThreshold !== stored.reorder_threshold)
    body.reorder_threshold = p.reorderThreshold;
  if (p.targetStock !== stored.target_stock) body.target_stock = p.targetStock;
  return body;
}
