import { formatGhs } from "../money/ghs";
import { badResponse } from "../data/types";
import { formatDateTime } from "../approvals/format";

export const AUDIT_ACTIONS = [
  "submission_approved",
  "submission_rejected",
  "stock_adjusted",
  "flag_resolved",
  "user_created",
  "user_role_changed",
  "user_deactivated",
  "user_reactivated",
  "items_merged",
  "item_created",
  "item_updated",
  "item_deactivated",
  "item_reactivated",
  "user_password_changed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const ACTION_LABEL: Record<AuditAction, string> = {
  submission_approved: "Approved submission",
  submission_rejected: "Rejected submission",
  stock_adjusted: "Adjusted stock",
  flag_resolved: "Resolved flag",
  user_created: "Created user",
  user_role_changed: "Changed role",
  user_deactivated: "Deactivated user",
  user_reactivated: "Reactivated user",
  items_merged: "Items merged",
  item_created: "Created item",
  item_updated: "Edited item",
  item_deactivated: "Deactivated item",
  item_reactivated: "Reactivated item",
  user_password_changed: "Changed password",
};

/** The words of an action; an action this app does not know is shown as the server wrote it. */
export const actionLabel = (action: string) =>
  (ACTION_LABEL as Record<string, string | undefined>)[action] ?? action;

const TARGET_LABEL: Record<string, string> = {
  submission: "Submission",
  batch: "Batch",
  flag: "Flag",
  user: "User",
  item: "Item",
};

export interface AuditRow {
  id: string;
  actorId: string;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string;
  targetEmail: string | null;
  /** null when nothing existed before. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  createdAt: string;
}

const SELECT =
  "id,actor_id,actor_email,action,target_type,target_id,target_email,before,after,created_at";

/** The table, select and filter of the audit list; the order and page are added by `pagedRead`. */
export const auditBase = (action: AuditAction | null) =>
  `admin_audit_log?select=${SELECT}` +
  (action === null ? "" : `&action=eq.${action}`);

export const auditEntryPath = (id: string) =>
  `admin_audit_log?select=${SELECT}&id=eq.${id}`;

const bad = badResponse;
const isStr = (v: unknown): v is string => typeof v === "string";
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (!isStr(v)) throw bad();
  return v;
};

function parseRow(raw: unknown): AuditRow {
  if (!isObj(raw)) throw bad();
  if (
    !isStr(raw.id) ||
    !isStr(raw.actor_id) ||
    !isStr(raw.action) ||
    !isStr(raw.target_type) ||
    !isStr(raw.target_id) ||
    !isStr(raw.created_at)
  )
    throw bad();
  const before =
    raw.before === null || raw.before === undefined ? null : raw.before;
  if (before !== null && !isObj(before)) throw bad();
  if (!isObj(raw.after)) throw bad();
  return {
    id: raw.id,
    actorId: raw.actor_id,
    actorEmail: strOrNull(raw.actor_email),
    action: raw.action,
    targetType: raw.target_type,
    targetId: raw.target_id,
    targetEmail: strOrNull(raw.target_email),
    before,
    after: raw.after,
    createdAt: raw.created_at,
  };
}

/** The rows of an audit answer; anything else is `bad_response`. */
export function parseAudit(text: string): AuditRow[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!Array.isArray(body)) throw bad();
  return body.map(parseRow);
}

/** First occurrence wins: the log grows while the Admin pages through it. */
export function dedupe(rows: AuditRow[]): AuditRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

const short = (id: string) => id.slice(0, 8);

/** The actor's e-mail, or `Deleted user <first 8 characters of the id>`. */
export const actorLabel = (r: AuditRow) =>
  r.actorEmail ?? `Deleted user ${short(r.actorId)}`;

const nameIn = (obj: unknown, key: string): string | null => {
  const v = isObj(obj) && isObj(obj[key]) ? obj[key].name : null;
  return isStr(v) ? v : null;
};

/** `Merged "<duplicate>" into "<survivor>" (2 batches, 3 submissions)`; null when the entry lacks them. */
function mergeSummary(r: AuditRow): string | null {
  const dup = nameIn(r.after, "duplicate");
  const keep = nameIn(r.after, "survivor");
  const b = r.after.batches_moved;
  const s = r.after.submissions_moved;
  if (dup === null || keep === null || typeof b !== "number") return null;
  if (typeof s !== "number") return null;
  return `Merged "${dup}" into "${keep}" (${b} batches, ${s} submissions)`;
}

/** `Submission 1a2b3c4d`, or `User <e-mail>`. A type this app does not know is shown as written. */
export function targetLabel(r: AuditRow): string {
  if (r.action === "items_merged") {
    const text = mergeSummary(r);
    if (text !== null) return text;
  }
  if (r.targetType === "item" && r.action !== "items_merged") {
    const name = r.after.name;
    return `Item ${typeof name === "string" && name !== "" ? name : short(r.targetId)}`;
  }
  const kind = TARGET_LABEL[r.targetType] ?? r.targetType;
  const detail =
    r.targetType === "user" && r.targetEmail !== null
      ? r.targetEmail
      : short(r.targetId);
  return `${kind} ${detail}`;
}

export const whenLabel = (r: AuditRow) => formatDateTime(r.createdAt);

const MONEY_FIELDS = new Set(["selling_price", "cost_price"]);

/** `name: value` for every field. Prices are pesewas shown in GHS; everything else as text. */
export function fieldLines(obj: Record<string, unknown>): string[] {
  return Object.entries(obj).map(([name, value]) => {
    if (
      MONEY_FIELDS.has(name) &&
      typeof value === "number" &&
      Number.isSafeInteger(value)
    )
      return `${name}: ${formatGhs(value)}`;
    if (typeof value === "string") return `${name}: ${value}`;
    return `${name}: ${JSON.stringify(value)}`;
  });
}
