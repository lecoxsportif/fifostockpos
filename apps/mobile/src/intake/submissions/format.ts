/** Pure text formatters of "My submissions". No Intl: Hermes may lack it. */

export const REASON_PREVIEW_CHARS = 200;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const pad2 = (n: number) => String(n).padStart(2, "0");

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * Epoch ms of `2026-11-14T10:05:00.000Z` or the Postgres form `2026-11-14 10:05:00+00`
 * (parsed by hand: `new Date` does not accept the second form everywhere). A text with
 * no zone is read as UTC. null when it is not a real date.
 */
export function parseTimestamp(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const m = TIMESTAMP.exec(text.trim());
  if (m === null) return null;
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const second = m[6] === undefined ? 0 : Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59)
    return null;
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  if (new Date(utc).getUTCDate() !== day) return null; // 31 Feb and the like
  let offsetMin = 0;
  const zone = m[7];
  if (zone !== undefined && zone !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    const hh = Number(digits.slice(0, 2));
    const mm = digits.length > 2 ? Number(digits.slice(2)) : 0;
    offsetMin = (zone[0] === "-" ? -1 : 1) * (hh * 60 + mm);
  }
  return utc - offsetMin * 60000;
}

/** `D Mon YYYY, HH:mm` in the phone's local time zone, or `Date unknown`. */
export function formatDate(text: unknown): string {
  const ms = parseTimestamp(text);
  if (ms === null) return "Date unknown";
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** A whole number with comma thousands separators, no unit. */
export function formatQuantity(value: unknown): string {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "0";
  const digits = String(Math.trunc(Math.abs(n)));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return n < 0 ? `-${grouped}` : grouped;
}

export interface ReasonView {
  /** The text after `Reason: `, already cut when it is long. */
  preview: string;
  /** The whole trimmed text. */
  full: string;
  truncated: boolean;
}

/** A rejection reason as stored, trimmed, cut at `REASON_PREVIEW_CHARS` characters. */
export function reasonView(reason: string | null | undefined): ReasonView {
  const full = (reason ?? "").trim();
  if (full === "") {
    return {
      preview: "No reason given.",
      full: "No reason given.",
      truncated: false,
    };
  }
  const chars = Array.from(full);
  if (chars.length <= REASON_PREVIEW_CHARS) {
    return { preview: full, full, truncated: false };
  }
  return {
    preview: `${chars.slice(0, REASON_PREVIEW_CHARS).join("")}...`,
    full,
    truncated: true,
  };
}
