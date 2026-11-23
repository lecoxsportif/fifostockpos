import type { TableSpec } from "../table/params";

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
