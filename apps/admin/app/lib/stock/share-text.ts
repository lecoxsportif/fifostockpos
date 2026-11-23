import type { ShoppingRow } from "./lists";

/** The UTC date as `YYYY-MM-DD` (Ghana is UTC+0). */
export const utcDate = (now: Date) => now.toISOString().slice(0, 10);

/** Title, blank line, one `<name> (<unit>): <quantity>` line per row; no trailing newline. */
export function shoppingText(rows: readonly ShoppingRow[], now: Date): string {
  const lines = rows.map((r) => `${r.name} (${r.unit}): ${r.quantityNeeded}`);
  return [`Shopping list ${utcDate(now)}`, "", ...lines].join("\n");
}
