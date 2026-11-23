"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../../../lib/data/client";
import { isUuidText } from "../../../lib/items/ids";
import type { RawRow } from "../../../lib/shifts/api";
import {
  refundView,
  saleView,
  shiftView,
  toRaw,
} from "../../../lib/shifts/model";
import { SHIFT_LINES_SPEC } from "../../../lib/shifts/spec";
import { useTable } from "../../../lib/table/use-table";
import { TableView, type Column } from "../../../lib/ui/data-table";
import { SessionEnded } from "../../../lib/ui/session-ended";

type Phase =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; session: boolean }
  | { kind: "ready"; shift: RawRow };

/** `/shifts/<id>`: a UUID that is not one never reaches the server. */
export function ShiftDetail({ id }: { id: string }) {
  if (!isUuidText(id))
    return (
      <main>
        <h1>Shift</h1>
        <p>This shift could not be found</p>
      </main>
    );
  return <Loaded id={id} />;
}

function Loaded({ id }: { id: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    setPhase({ kind: "loading" });
    const res = await callApi<{ shift: RawRow | null }>(
      "GET",
      `/api/admin/shifts/${id}`,
    );
    if (mine !== gen.current) return;
    if (!res.ok)
      setPhase({ kind: "error", session: res.kind === "unauthorized" });
    else
      setPhase(
        res.data.shift
          ? { kind: "ready", shift: res.data.shift }
          : { kind: "missing" },
      );
  }, [id]);
  useEffect(() => {
    void load();
    return () => {
      gen.current++;
    };
  }, [load]);

  return (
    <main>
      <h1>Shift</h1>
      <p>
        <Link href="/shifts">Back to shifts</Link>
      </p>
      {phase.kind === "loading" ? <p role="status">Loading...</p> : null}
      {phase.kind === "missing" ? <p>This shift could not be found</p> : null}
      {phase.kind === "error" ? (
        <div>
          {phase.session ? <SessionEnded /> : null}
          <p role="alert">Could not load the shift</p>
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}
      {phase.kind === "ready" ? (
        <>
          <ShiftFields data={phase.shift} />
          <Sales id={id} />
          <Refunds id={id} />
        </>
      ) : null}
    </main>
  );
}

function ShiftFields({ data }: { data: RawRow }) {
  const v = shiftView(data);
  const flagged = !v.open && v.flagged;
  const rows: [string, string][] = [
    ["Cashier", v.cashier],
    ["Opened", v.opened],
    ["Opening float", v.openingFloat],
    ...(v.open
      ? ([["Closed", "Open"]] as [string, string][])
      : ([
          ["Closed", v.closed],
          ["Expected cash", v.expectedCash],
          ["Counted cash", v.countedCash],
          ["Variance", v.variance],
          ["Card total", v.cardTotal],
          ["Mobile Money total", v.mobileMoneyTotal],
        ] as [string, string][])),
  ];
  return (
    <section
      aria-label="Shift"
      className={flagged ? "card card-flagged" : "card"}
    >
      <dl className="fields">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {v.updatedAfterClose ? (
        <p className="label">Updated after close</p>
      ) : null}
    </section>
  );
}

const SALES_OPTIONS = { spec: SHIFT_LINES_SPEC, filters: [], prefix: "sales_" };
const REFUNDS_OPTIONS = {
  spec: SHIFT_LINES_SPEC,
  filters: [],
  prefix: "refunds_",
};

const SALE_COLUMNS: Column<RawRow>[] = [
  {
    sortKey: "time",
    header: "Time",
    cell: (r) => saleView(toRaw(r), 0).time,
  },
  { header: "Method", cell: (r) => saleView(toRaw(r), 0).method },
  {
    header: "Payment reference",
    cell: (r) => saleView(toRaw(r), 0).reference ?? "",
  },
  {
    header: "Items",
    cell: (r) => {
      const lines = saleView(toRaw(r), 0).lines;
      if (lines === null) return "Lines not received yet";
      return (
        <ul className="plain-list">
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      );
    },
  },
];

const REFUND_COLUMNS: Column<RawRow>[] = [
  {
    sortKey: "time",
    header: "Time",
    cell: (r) => refundView(toRaw(r), 0).time,
  },
  { header: "Item", cell: (r) => refundView(toRaw(r), 0).item },
  { header: "Quantity", cell: (r) => refundView(toRaw(r), 0).quantity },
  { header: "Method", cell: (r) => refundView(toRaw(r), 0).method },
  { header: "Reason", cell: (r) => refundView(toRaw(r), 0).reason },
  { header: "Refunded value", cell: (r) => refundView(toRaw(r), 0).value },
];

const key = (r: RawRow, i: number) =>
  typeof r.id === "string" ? r.id : `row-${i}`;

function Sales({ id }: { id: string }) {
  const table = useTable<RawRow>(
    `/api/admin/shifts/${id}/sales`,
    SALES_OPTIONS,
  );
  return (
    <section>
      <h2>Sales</h2>
      <TableView
        table={table}
        columns={SALE_COLUMNS}
        rowKey={key}
        label="Sales"
        failText="Could not load sales"
        retryLabel="Retry"
        refreshLabel="Refresh sales"
        empty="No sales"
      />
    </section>
  );
}

function Refunds({ id }: { id: string }) {
  const table = useTable<RawRow>(
    `/api/admin/shifts/${id}/refunds`,
    REFUNDS_OPTIONS,
  );
  return (
    <section>
      <h2>Refunds</h2>
      <TableView
        table={table}
        columns={REFUND_COLUMNS}
        rowKey={key}
        label="Refunds"
        failText="Could not load refunds"
        retryLabel="Retry"
        refreshLabel="Refresh refunds"
        empty="No refunds"
      />
    </section>
  );
}
