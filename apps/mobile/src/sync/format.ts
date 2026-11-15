/** Pure text rules of the sync status (#35). Hand-written: no Intl, no toLocale*. */
import { parseTimestamp } from "../db/timestamps";
import { formatDate } from "../intake/submissions/format";
import { SYNC_STALE_AFTER_HOURS } from "./constants";

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function lastSyncedMs(lastSyncedAt: Date | null): number | null {
  if (lastSyncedAt === null) return null;
  const ms = lastSyncedAt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** `just now`, `N min ago`, `N h ago` or `N d ago` (floor; the future counts as now). */
export function relativeAgo(ageMs: number): string {
  const age = Math.max(0, ageMs);
  if (age < MIN) return "just now";
  if (age < HOUR) return `${Math.floor(age / MIN)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  return `${Math.floor(age / DAY)} d ago`;
}

/** The sync time part of the header. */
export function formatSyncedAgo(
  lastSyncedAt: Date | null,
  now: number,
): string {
  const ms = lastSyncedMs(lastSyncedAt);
  if (ms === null) return "never synced";
  return `synced ${relativeAgo(now - ms)}`;
}

/** The `Last synced: ...` line of the details. */
export function formatLastSynced(
  lastSyncedAt: Date | null,
  now: number,
): string {
  const ms = lastSyncedMs(lastSyncedAt);
  if (ms === null) return "Last synced: never";
  return `Last synced: ${formatDate(new Date(ms).toISOString())} (${relativeAgo(now - ms)})`;
}

/** `less than 1 min`, `N min`, `N h` or `N d` (floor). A negative wait counts as 0. */
export function formatWaited(waitedMs: number): string {
  const waited = Math.max(0, waitedMs);
  if (waited < MIN) return "less than 1 min";
  if (waited < HOUR) return `${Math.floor(waited / MIN)} min`;
  if (waited < DAY) return `${Math.floor(waited / HOUR)} h`;
  return `${Math.floor(waited / DAY)} d`;
}

/** Epoch ms of the oldest queued write, or null when none or unreadable. */
export function oldestMs(oldestQueuedAt: string | null): number | null {
  return oldestQueuedAt === null ? null : parseTimestamp(oldestQueuedAt);
}

/** Stale: something is queued and the oldest has waited strictly longer than the limit. */
export function isStale(
  pending: number | null,
  oldest: number | null,
  now: number,
): boolean {
  if (pending === null || pending <= 0 || oldest === null) return false;
  return Math.max(0, now - oldest) > SYNC_STALE_AFTER_HOURS * HOUR;
}

export function pendingText(pending: number): string {
  return pending > 0
    ? `${pending} waiting to upload`
    : "Nothing waiting to upload";
}

export function failedText(failed: number): string {
  return `${failed} failed to upload`;
}

export function tableLabel(tableName: string): string {
  switch (tableName) {
    case "sales":
      return "Sale";
    case "sale_lines":
      return "Sale line";
    case "refunds":
      return "Refund";
    case "purchase_submissions":
      return "Purchase";
    case "items":
      return "New item";
    case "shifts":
      return "Shift";
    default:
      return "Record";
  }
}

export function reasonLabel(reason: string): string {
  switch (reason) {
    case "rejected":
      return "The server refused this record.";
    case "skipped":
      return "Not sent because the record before it was refused.";
    case "not_allowed":
      return "This kind of change is not allowed.";
    case "photo_failed":
      return "The photo could not be uploaded.";
    default:
      return "This record could not be uploaded.";
  }
}
