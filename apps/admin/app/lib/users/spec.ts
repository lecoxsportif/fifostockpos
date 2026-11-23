import type { TableSpec } from "../table/params";

/**
 * The Users table is sorted in the browser (the `admin-users` function cannot page), so the
 * columns are only names here. The default is the order of the function: active first, then
 * email (ties are always broken by email).
 */
export const USERS_SPEC: TableSpec = {
  sorts: {
    email: { columns: ["email"] },
    role: { columns: ["role"] },
    status: { columns: ["active"] },
    created: { columns: ["created_at"] },
  },
  defaultSort: "status",
  defaultDir: "asc",
};

export const USERS_FILTERS = ["q", "role", "status"] as const;
