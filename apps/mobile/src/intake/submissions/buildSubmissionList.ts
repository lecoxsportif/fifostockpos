import type {
  FailedUploadRow,
  MySubmissionRow,
  PhotoUploadRow,
} from "../../db";
import {
  formatDate,
  formatQuantity,
  reasonView,
  type ReasonView,
} from "./format";

export type FailedReason = FailedUploadRow["reason"];

export interface SubmissionEntry {
  kind: "submission";
  key: string;
  id: string;
  itemName: string;
  quantity: string;
  /** The whole line: `Date: 14 Nov 2026, 10:05` or `Date unknown`. */
  dateLine: string;
  source: string | null;
  sync: "Waiting to upload" | "Uploaded";
  photoWaiting: boolean;
  /** Only under `Uploaded`. */
  approval: {
    label: "Pending approval" | "Approved" | "Rejected" | "Status unknown";
    reason: ReasonView | null;
  } | null;
}

export interface FailedEntry {
  kind: "failed";
  key: string;
  /** `failed_uploads.id`. */
  failedId: string;
  reason: FailedReason;
  /** Item name, or `New item: <name>`. */
  title: string;
  /** Quantity, date and source lines (empty for a new item). */
  lines: string[];
  reasonText: string;
  errorCode: string | null;
  canRetry: boolean;
}

export interface HeadingEntry {
  kind: "heading";
  key: string;
}

export type ListEntry = HeadingEntry | FailedEntry | SubmissionEntry;

const REASON_TEXT: Record<FailedReason, string> = {
  photo_failed: "The photo could not be uploaded.",
  rejected: "The server refused this record. Enter the purchase again.",
  skipped:
    "Not sent because the record before it was refused. Enter the purchase again.",
  not_allowed: "This kind of change is not allowed.",
};

const NEVER_SENT =
  "This record was never sent to the Admin and will be removed from this phone. This cannot be undone.";

export const DISMISS_MESSAGE: Record<FailedReason, string> = {
  photo_failed:
    "The purchase and its photo will be deleted from this phone. This cannot be undone.",
  rejected: NEVER_SENT,
  skipped: NEVER_SENT,
  not_allowed: NEVER_SENT,
};

const SOURCE: Record<string, string> = {
  makola: "Makola",
  melchior: "Melchior",
};

function parsePayload(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const dateLine = (v: unknown): string => {
  const d = formatDate(v);
  return d === "Date unknown" ? d : `Date: ${d}`;
};

const str = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : null;

function approvalOf(
  row: MySubmissionRow["submission"],
): NonNullable<SubmissionEntry["approval"]> {
  switch (row.status) {
    case "pending":
      return { label: "Pending approval", reason: null };
    case "approved":
      return { label: "Approved", reason: null };
    case "rejected":
      return { label: "Rejected", reason: reasonView(row.rejectionReason) };
    default:
      return { label: "Status unknown", reason: null };
  }
}

/**
 * The one list of the screen: a `Failed uploads` block (one entry per `failed_uploads`
 * row, newest first), then the buyer's submissions in the order the data layer gave them.
 */
export function buildSubmissionList(input: {
  mine: readonly MySubmissionRow[];
  failed: readonly FailedUploadRow[];
  photos: readonly PhotoUploadRow[];
}): ListEntry[] {
  const { mine, failed, photos } = input;

  // The data layer orders by failed_at then rowid, ascending: reversed is newest first.
  const failedNewestFirst = [...failed].reverse();
  const failedRecordIds = new Set(failed.map((f) => f.recordId));
  const mineById = new Map(mine.map((m) => [m.submission.id, m]));
  const failedItemNames = new Map<string, string>();
  for (const f of failed) {
    if (f.tableName !== "items") continue;
    const name = str(parsePayload(f.payload).name);
    if (name !== null) failedItemNames.set(f.recordId, name);
  }
  const photoWaiting = new Set(
    photos
      .filter((p) => p.status === "pending" || p.status === "uploading")
      .map((p) => p.id),
  );

  const entries: ListEntry[] = [];
  if (failedNewestFirst.length > 0) {
    entries.push({ kind: "heading", key: "failed-heading" });
  }
  for (const f of failedNewestFirst) {
    const payload = parsePayload(f.payload);
    let title: string;
    let lines: string[] = [];
    if (f.tableName === "items") {
      title = `New item: ${str(payload.name) ?? "Unknown item"}`;
    } else if (f.tableName === "purchase_submissions") {
      const itemId = str(payload.item_id);
      title =
        (itemId !== null ? failedItemNames.get(itemId) : undefined) ??
        mineById.get(f.recordId)?.itemName ??
        "Unknown item";
      lines = [
        `Quantity: ${formatQuantity(payload.quantity)}`,
        dateLine(payload.captured_at),
      ];
      const source = SOURCE[String(payload.mode)];
      if (source !== undefined) lines.push(`Source: ${source}`);
    } else {
      title = "Unsent record";
    }
    entries.push({
      kind: "failed",
      key: `failed-${f.id}`,
      failedId: f.id,
      reason: f.reason,
      title,
      lines,
      reasonText: REASON_TEXT[f.reason] ?? "This record could not be uploaded.",
      errorCode: f.errorCode,
      canRetry: f.reason === "photo_failed",
    });
  }

  for (const row of mine) {
    const s = row.submission;
    if (failedRecordIds.has(s.id)) continue; // shown in the failed block
    entries.push({
      kind: "submission",
      key: `submission-${s.id}`,
      id: s.id,
      itemName: row.itemName ?? failedItemNames.get(s.itemId) ?? "Unknown item",
      quantity: formatQuantity(s.quantity),
      dateLine: dateLine(s.capturedAt),
      source: SOURCE[s.mode] ?? null,
      sync: row.queued ? "Waiting to upload" : "Uploaded",
      photoWaiting: row.queued && photoWaiting.has(s.id),
      approval: row.queued ? null : approvalOf(s),
    });
  }
  return entries;
}
