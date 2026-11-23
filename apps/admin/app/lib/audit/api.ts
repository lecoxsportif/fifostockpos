import { isUuid, read } from "../data/server";
import { parseTableState } from "../table/params";
import { pagedRead, type Paged } from "../table/server";
import {
  AUDIT_ACTIONS,
  auditBase,
  auditEntryPath,
  parseAudit,
  type AuditAction,
  type AuditRow,
} from "./model";
import { AUDIT_SPEC } from "./spec";

/** One page of the audit log (a GET only); the query comes from the browser. */
export async function listAudit(
  token: string,
  query: URLSearchParams,
): Promise<Paged<AuditRow>> {
  const action = query.get("action");
  const known = (AUDIT_ACTIONS as readonly string[]).includes(action ?? "")
    ? (action as AuditAction)
    : null;
  return pagedRead(
    token,
    auditBase(known),
    AUDIT_SPEC,
    parseTableState(query, AUDIT_SPEC),
    parseAudit,
  );
}

export async function getAudit(
  token: string,
  id: string,
): Promise<{ row: AuditRow | null }> {
  if (!isUuid(id)) return { row: null };
  return {
    row: parseAudit((await read(token, auditEntryPath(id))).text)[0] ?? null,
  };
}
