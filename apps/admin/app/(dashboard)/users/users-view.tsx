"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { formatDateTime } from "../../lib/approvals/format";
import { USERS_CAP } from "../../lib/constants";
import {
  ROLES,
  ROLE_LABEL,
  roleText,
  type AdminUser,
} from "../../lib/users/model";
import { USERS_FILTERS, USERS_SPEC } from "../../lib/users/spec";
import { fetchUsers } from "../../lib/users/use-user-list";
import {
  useClientTable,
  type ClientTableOptions,
} from "../../lib/table/use-table";
import {
  FilterBar,
  SearchBox,
  SelectFilter,
  TableView,
  type Column,
} from "../../lib/ui/data-table";

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const time = (u: AdminUser) =>
  u.created_at === null ? 0 : Date.parse(u.created_at);

const OPTIONS: ClientTableOptions<AdminUser> = {
  spec: USERS_SPEC,
  filters: USERS_FILTERS,
  compare: {
    email: (a, b) => text(a.email, b.email),
    role: (a, b) => text(a.role ?? "", b.role ?? ""),
    status: (a, b) => Number(!a.active) - Number(!b.active),
    created: (a, b) => time(a) - time(b),
  },
  // Ties are broken by email, then id, in the order of the function
  idOf: (u) => `${u.email}\u0000${u.id}`,
  empty: {
    role: (u) => u.role === null,
    created: (u) => u.created_at === null || Number.isNaN(time(u)),
  },
  matches: (u, f) => {
    const q = (f.q ?? "").trim().toLowerCase();
    if (q !== "" && !u.email.toLowerCase().includes(q)) return false;
    if (f.role === "none" ? u.role !== null : f.role && u.role !== f.role)
      return false;
    if (f.status === "active" && !u.active) return false;
    if (f.status === "inactive" && u.active) return false;
    return true;
  },
};

/** `/users`: every user from the `admin-users` function, sorted, filtered and paged here. */
export function UsersView() {
  const [self, setSelf] = useState("");
  const [capped, setCapped] = useState(false);
  const load = useCallback(async () => {
    const res = await fetchUsers();
    if (!res.ok) return res;
    setSelf(res.data.self);
    setCapped(res.data.users.length >= USERS_CAP);
    return { ok: true as const, rows: res.data.users };
  }, []);
  const table = useClientTable<AdminUser>(load, OPTIONS);

  const columns: Column<AdminUser>[] = [
    {
      sortKey: "email",
      header: "Email",
      cell: (u) => (
        <>
          <Link href={`/users/${u.id}`}>{u.email}</Link>
          {u.id === self ? <span className="tag">You</span> : null}
        </>
      ),
    },
    { sortKey: "role", header: "Role", cell: (u) => roleText(u.role) },
    {
      sortKey: "status",
      header: "Status",
      cell: (u) => (u.active ? "Active" : "Inactive"),
    },
    {
      sortKey: "created",
      header: "Created",
      cell: (u) => (u.created_at === null ? "" : formatDateTime(u.created_at)),
    },
  ];

  return (
    <main>
      <h1>Users</h1>
      <p>
        <Link href="/users/new">New user</Link>
      </p>
      {capped ? <p role="status">Only the first 200 users are shown</p> : null}
      <FilterBar table={table}>
        <SearchBox
          label="Email"
          value={table.filters.q ?? ""}
          onApply={(q) => table.setFilters({ q })}
        />
        <SelectFilter
          label="Role"
          value={table.filters.role ?? ""}
          options={[
            { value: "", label: "All" },
            ...ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] })),
            { value: "none", label: "No role" },
          ]}
          onChange={(role) => table.setFilters({ role })}
        />
        <SelectFilter
          label="Status"
          value={table.filters.status ?? ""}
          options={[
            { value: "", label: "All" },
            { value: "active", label: "Active" },
            { value: "inactive", label: "Inactive" },
          ]}
          onChange={(status) => table.setFilters({ status })}
        />
      </FilterBar>
      <TableView
        table={table}
        columns={columns}
        rowKey={(u) => u.id}
        label="Users"
        failText="Could not load users"
        empty={table.filtered ? "No users match" : "No users yet"}
      />
    </main>
  );
}
