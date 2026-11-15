/** The text of a count badge: nothing at 0 (or no answer), `N` up to 99, `99+` from 100. */
export function badgeText(count: number | null): string | null {
  if (count === null || count <= 0) return null;
  return count >= 100 ? "99+" : String(count);
}

/** The row label, for example `Approvals, 3 pending submissions`. */
export function rowLabel(
  name: string,
  count: number | null,
  noun: { one: string; many: string } | null,
): string {
  const text = badgeText(count);
  if (!text || !noun) return name;
  if (text === "99+") return `${name}, more than 99 ${noun.many}`;
  return `${name}, ${text} ${text === "1" ? noun.one : noun.many}`;
}
