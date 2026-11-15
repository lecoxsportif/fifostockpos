/** Pure text formatters of "My submissions". No Intl: Hermes may lack it. */
import { parseTimestamp } from "../../db/timestamps";

export { parseTimestamp };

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
