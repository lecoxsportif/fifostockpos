/** A cell written exactly as given: no formula guard (a money column such as `-14.00`). */
export interface RawCell {
  raw: string;
}
/**
 * A string is a text cell and gets the formula guard. A number is written as it is and is
 * never changed; so is a boolean.
 */
export type Cell = string | number | boolean | RawCell;

export const raw = (text: string): RawCell => ({ raw: text });

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

function quote(text: string): string {
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function cell(c: Cell): string {
  if (typeof c === "number") return Number.isFinite(c) ? String(c) : "";
  if (typeof c === "boolean") return c ? "true" : "false";
  if (typeof c === "string") return quote(FORMULA_START.test(c) ? `'${c}` : c);
  return quote(c.raw);
}

/**
 * RFC 4180 text: `,` separator, `\r\n` after every line (the last too), a field quoted when it
 * holds `,`, `"`, `\r` or `\n`, `"` doubled. Text that starts with `=`, `+`, `-`, `@`, tab or
 * carriage return gets a leading `'` so a spreadsheet does not run it. The header is fixed
 * text and is never guarded. The caller makes a `Blob` from it, which is UTF-8 without a BOM.
 */
export function toCsv(
  header: readonly string[],
  rows: readonly (readonly Cell[])[],
): string {
  const lines = [header.map(quote).join(",")];
  for (const row of rows) lines.push(row.map(cell).join(","));
  return lines.map((l) => `${l}\r\n`).join("");
}
