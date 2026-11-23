"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { callApi } from "../../lib/data/client";
import { cashierLabel, shiftView } from "../../lib/shifts/model";
import { checkDates } from "../../lib/shifts/filters";
import { SHIFTS_FILTERS, SHIFTS_SPEC } from "../../lib/shifts/spec";
import type { RawRow } from "../../lib/shifts/api";
import { useTable } from "../../lib/table/use-table";
import {
  FilterBar,
  SelectFilter,
  TableView,
  type Column,
} from "../../lib/ui/data-table";

const OPTIONS = { spec: SHIFTS_SPEC, filters: SHIFTS_FILTERS };

/** An open shift shows only its opening float: the other money cells are empty. */
const closedOnly = (
  r: RawRow,
  pick: (v: ReturnType<typeof shiftView>) => string,
) => {
  const v = shiftView(r);
  return v.open ? "" : pick(v);
};

const COLUMNS: Column<RawRow>[] = [
  {
    sortKey: "cashier",
    header: "Cashier",
    cell: (r) => {
      const v = shiftView(r);
      return typeof r.id === "string" ? (
        <Link href={`/shifts/${r.id}`}>{v.cashier}</Link>
      ) : (
        v.cashier
      );
    },
  },
  { sortKey: "opened", header: "Opened", cell: (r) => shiftView(r).opened },
  {
    sortKey: "closed",
    header: "Closed",
    cell: (r) => {
      const v = shiftView(r);
      return v.open ? "Open" : v.closed;
    },
  },
  {
    sortKey: "float",
    header: "Opening float",
    cell: (r) => shiftView(r).openingFloat,
  },
  {
    sortKey: "expected",
    header: "Expected",
    cell: (r) => closedOnly(r, (v) => v.expectedCash),
  },
  {
    sortKey: "counted",
    header: "Counted",
    cell: (r) => closedOnly(r, (v) => v.countedCash),
  },
  {
    sortKey: "variance",
    header: "Variance",
    cell: (r) => {
      const v = shiftView(r);
      if (v.open) return "";
      return (
        <>
          {v.variance}
          {v.updatedAfterClose ? (
            <span className="tag">Updated after close</span>
          ) : null}
        </>
      );
    },
  },
  {
    sortKey: "card",
    header: "Card",
    cell: (r) => closedOnly(r, (v) => v.cardTotal),
  },
  {
    sortKey: "mobile",
    header: "Mobile Money",
    cell: (r) => closedOnly(r, (v) => v.mobileMoneyTotal),
  },
];

/** `/shifts`: the shifts of every cashier, read-only. */
export function ShiftsView() {
  const table = useTable<RawRow>("/api/admin/shifts", OPTIONS);
  const [cashiers, setCashiers] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    void callApi<{ rows: string[] }>("GET", "/api/admin/shifts/cashiers").then(
      (res) => {
        if (live && res.ok && Array.isArray(res.data.rows))
          setCashiers(res.data.rows);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const cashier = table.filters.cashier ?? "";
  const options = [
    { value: "", label: "All cashiers" },
    ...cashiers.map((id) => ({ value: id, label: cashierLabel(id) })),
  ];
  // A cashier in the address who is not in the list (yet) is still shown
  if (cashier !== "" && !cashiers.includes(cashier))
    options.push({ value: cashier, label: cashierLabel(cashier) });

  return (
    <main>
      <h1>Shifts</h1>
      <FilterBar table={table}>
        <SelectFilter
          label="Cashier"
          value={cashier}
          options={options}
          onChange={(v) => table.setFilters({ cashier: v })}
        />
        <DateFilters
          from={table.filters.from ?? ""}
          to={table.filters.to ?? ""}
          onApply={(from, to) => table.setFilters({ from, to })}
        />
      </FilterBar>
      <TableView
        table={table}
        columns={COLUMNS}
        rowKey={(r) => String(r.id)}
        rowClass={(r) => {
          const v = shiftView(r);
          return !v.open && v.flagged ? "row-flagged" : undefined;
        }}
        label="Shifts"
        failText="Could not load shifts"
        empty="no shifts found"
      />
    </main>
  );
}

/**
 * `From` and `To` as typed text. A valid pair is applied at once; an invalid one shows its
 * error and leaves the list as it is.
 */
function DateFilters({
  from,
  to,
  onApply,
}: {
  from: string;
  to: string;
  onApply: (from: string, to: string) => void;
}) {
  const [fromText, setFromText] = useState(from);
  const [toText, setToText] = useState(to);
  const applied = useRef({ from, to });
  const onApplyRef = useRef(onApply);
  onApplyRef.current = onApply;

  // The address changed by itself (Back, Clear filters, a copied link)
  useEffect(() => {
    if (from !== applied.current.from || to !== applied.current.to) {
      applied.current = { from, to };
      setFromText(from);
      setToText(to);
    }
  }, [from, to]);

  const check = checkDates(fromText, toText);

  const change = (nextFrom: string, nextTo: string) => {
    setFromText(nextFrom);
    setToText(nextTo);
    const c = checkDates(nextFrom, nextTo);
    if (!c.dates) return;
    const f = c.dates.from ?? "";
    const t = c.dates.to ?? "";
    if (f === applied.current.from && t === applied.current.to) return;
    applied.current = { from: f, to: t };
    onApplyRef.current(f, t);
  };

  return (
    <>
      <div>
        <label htmlFor="shifts-from">From</label>
        <input
          id="shifts-from"
          type="text"
          placeholder="YYYY-MM-DD"
          autoComplete="off"
          value={fromText}
          aria-invalid={check.fromError ? true : undefined}
          aria-describedby={check.fromError ? "shifts-from-error" : undefined}
          onChange={(e) => change(e.target.value, toText)}
        />
        {check.fromError ? (
          <p id="shifts-from-error" role="alert" className="field-error">
            {check.fromError}
          </p>
        ) : null}
      </div>
      <div>
        <label htmlFor="shifts-to">To</label>
        <input
          id="shifts-to"
          type="text"
          placeholder="YYYY-MM-DD"
          autoComplete="off"
          value={toText}
          aria-invalid={check.toError ? true : undefined}
          aria-describedby={check.toError ? "shifts-to-error" : undefined}
          onChange={(e) => change(fromText, e.target.value)}
        />
        {check.toError ? (
          <p id="shifts-to-error" role="alert" className="field-error">
            {check.toError}
          </p>
        ) : null}
      </div>
      <p className="hint">Days are counted in Ghana time (UTC).</p>
    </>
  );
}
