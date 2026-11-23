import { isUuid, read } from "../data/server";
import { parseTableState, type TableSpec } from "../table/params";
import { pagedRead, type Paged } from "../table/server";
import {
  AUDIT_ACTIONS,
  auditBase,
  auditEntryPath,
  parseAudit,
  type AuditAction,
  type AuditRow,
} from "./model";

export const AUDIT_SPEC: TableSpec = {
  sorts: {
    time: { columns: ["created_at"] },
    actor: { columns: ["actor_email", "actor_id"] },
    action: { columns: ["action"] },
    target: { columns: ["target_type", "target_email", "target_id"] },
  },
  defaultSort: "time",
  defaultDir: "desc",
};

export const AUDIT_FILTERS = ["action"] as const;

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
