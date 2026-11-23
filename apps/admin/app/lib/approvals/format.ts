import { formatGhs } from "../money/ghs";
import { MSG_NO_ANSWER, MSG_SESSION_ENDED, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";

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

const pad = (n: number) => String(n).padStart(2, "0");

/** The the browser's local time (local getters, never `getUTC*`); `DateImpl` is for tests. */
function parse(iso: string, DateImpl: DateConstructor): Date | null {
  // Postgres sends microseconds; keep to milliseconds so every engine parses it.
  const d = new DateImpl(iso.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** `16 Nov 2026, 14:05`, or `time unknown`. */
export function formatDateTime(
  iso: string,
  DateImpl: DateConstructor = Date,
): string {
  const d = parse(iso, DateImpl);
  if (!d) return "time unknown";
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `14:05:09` in the the browser's local time. */
export function formatClock(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const modeLabel = (mode: "melchior" | "makola") =>
  mode === "melchior" ? "Melchior" : "Makola";

export const buyerLabel = (buyerId: string) => `Buyer ${buyerId.slice(0, 8)}`;

export const itemLabel = (name: string, unit: string) => `${name} (${unit})`;

export const quantityLine = (quantity: number) => `Quantity: ${quantity}`;

export const barcodeLine = (barcode: string | null) =>
  `Barcode: ${barcode === null ? "none" : barcode}`;

export const unitCostLine = (unitCost: number, calculated: boolean) =>
  `Unit cost: ${formatGhs(unitCost)}${calculated ? " (calculated)" : ""}`;

export const totalPaidLine = (totalPaid: number) =>
  `Total paid: ${formatGhs(totalPaid)}`;

export const submittedLine = (iso: string, DateImpl: DateConstructor = Date) =>
  `Submitted ${formatDateTime(iso, DateImpl)}`;

export const capturedLine = (iso: string, DateImpl: DateConstructor = Date) =>
  `Captured ${formatDateTime(iso, DateImpl)}`;

export function isNewItem(item: {
  createdBy: string | null;
  creatorRole: string | null;
  batchCount: number;
}): boolean {
  return (
    item.createdBy !== null &&
    item.creatorRole === "buyer" &&
    item.batchCount === 0
  );
}

function reasonText(key: unknown, details: Record<string, unknown>): string {
  if (key === "duplicate_hash") return "same photo as an earlier submission";
  if (key === "time_gap") {
    const gap = details.gap_seconds;
    if (typeof gap === "number" && gap > 0)
      return "photo taken more than 24 h before upload";
    if (typeof gap === "number" && gap < 0)
      return "photo time is in the future";
    return "photo time does not match the upload";
  }
  return `unknown reason (${typeof key === "string" ? key : String(key)})`;
}

/** The `photo_suspect` flag line, in the order of `details.reasons`. */
export function flagLine(details: unknown): string {
  const d =
    details && typeof details === "object"
      ? (details as Record<string, unknown>)
      : {};
  const reasons = d.reasons;
  if (!Array.isArray(reasons) || reasons.length === 0)
    return "Suspect photo: reason unknown";
  return `Suspect photo: ${reasons.map((r) => reasonText(r, d)).join("; ")}`;
}

export type ActionKind = "approve" | "reject";

export interface ActionOutcome {
  message: string;
  /** The submission is gone: drop the row. */
  remove: boolean;
  /** The session ended: the page shows its own message and keeps what was typed. */
  session: boolean;
}

/** Maps by `code` and `kind`, never by HTTP status (P0002 and 55000 are HTTP 500). */
export function mapActionError(f: Fail, kind: ActionKind): ActionOutcome {
  const keep = (message: string, session = false): ActionOutcome => ({
    message,
    remove: false,
    session,
  });
  if (f.code === "55000")
    return { message: "Already actioned", remove: true, session: false };
  if (f.code === "P0002")
    return { message: "Submission not found", remove: true, session: false };
  if (f.kind === "forbidden" || f.code === "42501")
    return keep("You are not allowed to do this");
  if (f.code === "22023")
    return keep(
      kind === "reject"
        ? "Enter a reason"
        : "The price was rejected. Check it and try again",
    );
  if (f.kind === "no_answer") return keep(MSG_NO_ANSWER);
  if (f.kind === "unauthorized") return keep(MSG_SESSION_ENDED, true);
  return keep(MSG_WRONG);
}
