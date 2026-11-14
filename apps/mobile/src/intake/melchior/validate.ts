export const NAME_MAX = 100;
export const UNIT_MAX = 30;
const MAX_QUANTITY = BigInt(Number.MAX_SAFE_INTEGER);

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function checkQuantity(input: string): Checked<number> {
  const text = input.trim();
  if (text === "") return { ok: false, error: "Enter the quantity" };
  if (!/^[0-9]+$/.test(text) || BigInt(text) === 0n)
    return { ok: false, error: "Quantity must be a whole number of 1 or more" };
  if (BigInt(text) > MAX_QUANTITY)
    return { ok: false, error: "Quantity is too large" };
  return { ok: true, value: Number(text) };
}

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
