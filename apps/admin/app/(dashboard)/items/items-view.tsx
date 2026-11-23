"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { takeFlash } from "../../lib/items/flash";
import type { ItemRow } from "../../lib/items/rows";
import { ITEMS_FILTERS, ITEMS_SPEC } from "../../lib/items/spec";
import { useTable } from "../../lib/table/use-table";
import {
  FilterBar,
  SearchBox,
  SelectFilter,
  TableView,
  type Column,
} from "../../lib/ui/data-table";

const CREATED_BY: Record<string, string> = {
  admin: "Admin",
  buyer: "Buyer",
  cashier: "Cashier",
};

export const createdByText = (role: string | null) =>
  role === null ? "Not recorded" : (CREATED_BY[role] ?? role);

const OPTIONS = { spec: ITEMS_SPEC, filters: ITEMS_FILTERS };

const COLUMNS: Column<ItemRow>[] = [
  { sortKey: "name", header: "Name", cell: (r) => r.name },
  { sortKey: "unit", header: "Unit", cell: (r) => r.unit },
  {
    sortKey: "barcode",
    header: "Barcode",
    cell: (r) => r.barcode ?? "none",
  },
  { sortKey: "reorder", header: "Reorder at", cell: (r) => r.reorderThreshold },
  { sortKey: "target", header: "Target", cell: (r) => r.targetStock },
  {
    sortKey: "status",
    header: "Status",
    cell: (r) => (r.active ? "Active" : "Inactive"),
  },
  {
    sortKey: "creator",
    header: "Created by",
    cell: (r) => createdByText(r.creatorRole),
  },
  {
    header: "Actions",
    cell: (r) => (
      <span className="page-links">
        <Link href={`/items/${r.id}`}>Edit</Link>
        <Link href={`/items/${r.id}/batches`}>Batches</Link>
      </span>
    ),
  },
];

/** `/items`: the catalogue as a table; sort, filter and page are in the address. */
export function ItemsView() {
  const table = useTable<ItemRow>("/api/admin/items", OPTIONS);
  const [notice, setNotice] = useState<string | null>(null);

  // `Created <name>` or `Saved <name>` from the form that sent the Admin here
  useEffect(() => {
    setNotice(takeFlash());
  }, []);

  return (
    <main>
      <h1>Items</h1>
      <div role="status" aria-live="polite">
        {notice === null ? null : (
          <p className="notice">
            <span>{notice}</span>{" "}
            <button type="button" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </p>
        )}
      </div>
      <p>
        <Link href="/items/new">New item</Link>
      </p>
      <FilterBar table={table}>
        <SearchBox
          label="Name or barcode"
          value={table.filters.q ?? ""}
          onApply={(q) => table.setFilters({ q })}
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
        <label className="check">
          <input
            type="checkbox"
            checked={table.filters.buyer === "1"}
            onChange={(e) =>
              table.setFilters({ buyer: e.target.checked ? "1" : "" })
            }
          />
          Created by buyers
        </label>
      </FilterBar>
      <TableView
        table={table}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        label="Items"
        failText="Could not load items"
        empty={table.filtered ? "No items match" : "No items yet"}
      />
    </main>
  );
}
