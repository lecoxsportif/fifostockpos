"use client";

import Link from "next/link";
import { AUDIT_FILTERS, AUDIT_SPEC } from "../../lib/audit/spec";
import {
  ACTION_LABEL,
  AUDIT_ACTIONS,
  actionLabel,
  actorLabel,
  targetLabel,
  whenLabel,
  type AuditRow,
} from "../../lib/audit/model";
import { useTable } from "../../lib/table/use-table";
import {
  FilterBar,
  SelectFilter,
  TableView,
  type Column,
} from "../../lib/ui/data-table";

const OPTIONS = { spec: AUDIT_SPEC, filters: AUDIT_FILTERS };

const COLUMNS: Column<AuditRow>[] = [
  { sortKey: "time", header: "Time", cell: (r) => whenLabel(r) },
  { sortKey: "actor", header: "Actor", cell: (r) => actorLabel(r) },
  { sortKey: "action", header: "Action", cell: (r) => actionLabel(r.action) },
  { sortKey: "target", header: "Target", cell: (r) => targetLabel(r) },
  {
    header: "Details",
    cell: (r) => <Link href={`/audit/${r.id}`}>View</Link>,
  },
];

/** `/audit`: the Admin audit log, read-only (GET only; no button changes anything). */
export function AuditView() {
  const table = useTable<AuditRow>("/api/admin/audit", OPTIONS);
  return (
    <main>
      <h1>Audit</h1>
      <FilterBar table={table}>
        <SelectFilter
          label="Action"
          value={table.filters.action ?? ""}
          options={[
            { value: "", label: "All" },
            ...AUDIT_ACTIONS.map((a) => ({ value: a, label: ACTION_LABEL[a] })),
          ]}
          onChange={(action) => table.setFilters({ action })}
        />
      </FilterBar>
      <TableView
        table={table}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        label="Audit log"
        failText="Could not load the audit log"
        empty={
          table.filtered ? "No entries of this type" : "No audit entries yet"
        }
      />
    </main>
  );
}
