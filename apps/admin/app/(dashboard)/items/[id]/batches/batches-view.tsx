"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../../../../lib/data/client";
import { formatDateTime } from "../../../../lib/approvals/format";
import { failureDetail } from "../../../../lib/items/errors";
import { isUuidText } from "../../../../lib/items/ids";
import type { StoredItem } from "../../../../lib/items/validate";
import { formatGhs } from "../../../../lib/money/ghs";
import {
  CATEGORY_LABEL,
  validateAdjustment,
} from "../../../../lib/stock/change";
import { mapAdjustError } from "../../../../lib/stock/errors";
import {
  computePreview,
  type PreviewBatch,
} from "../../../../lib/stock/preview";
import {
  batchLabel,
  type Adjustment,
  type Batch,
  type OldestBatch,
} from "../../../../lib/stock/rows";
import { BATCHES_FILTERS, BATCHES_SPEC } from "../../../../lib/stock/spec";
import { useTable } from "../../../../lib/table/use-table";
import {
  FilterBar,
  SelectFilter,
  TableView,
  type Column,
} from "../../../../lib/ui/data-table";
import { SessionEnded } from "../../../../lib/ui/session-ended";
import { AdjustForm, STATUS_WORD, type FormState } from "./adjust-form";

const CHANGED = "The batch changed. Check the numbers again";
const OPTIONS = { spec: BATCHES_SPEC, filters: BATCHES_FILTERS };

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/**
 * After a reload: the form closes when its batch is gone, and a preview whose batch changed
 * goes back to the fields (the errors are then recomputed on the new numbers).
 */
function reconcile(f: FormState | null, batches: Batch[]): FormState | null {
  if (!f) return f;
  const batch = batches.find((b) => b.id === f.batchId);
  if (!batch) return null;
  if (
    f.step === "preview" &&
    !f.unknown &&
    f.snapshot &&
    (f.snapshot.remaining !== batch.quantityRemaining ||
      f.snapshot.status !== batch.status)
  )
    return { ...f, step: "fields", submitted: true, notice: CHANGED };
  return f;
}

function History({ items }: { items: Adjustment[] }) {
  return (
    <div>
      <p className="label">Adjustments</p>
      {items.length === 0 ? <p>No adjustments yet</p> : null}
      <ul className="plain-list">
        {items.map((a) => (
          <li key={a.id}>
            <p>{`${signed(a.quantityChange)} ${CATEGORY_LABEL[a.category]}`}</p>
            <p>{`Admin ${a.adjustedBy.slice(0, 8)}, ${formatDateTime(a.createdAt)}`}</p>
            <p>{`Reason: ${a.reason}`}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `/items/<id>/batches`: a UUID that is not one never reaches the server. */
export function BatchesView({ id }: { id: string }) {
  if (!isUuidText(id))
    return (
      <main>
        <h1>Batches</h1>
        <p>Item not found</p>
      </main>
    );
  return <Loaded id={id} />;
}

type ItemPhase =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; detail: string | null }
  | { kind: "ready"; item: StoredItem };

function Loaded({ id }: { id: string }) {
  const [phase, setPhase] = useState<ItemPhase>({ kind: "loading" });
  const [sessionEnded, setSessionEnded] = useState(false);
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    setPhase({ kind: "loading" });
    const res = await callApi<{ item: StoredItem | null }>(
      "GET",
      `/api/admin/items/${id}`,
    );
    if (mine !== gen.current) return;
    if (!res.ok) {
      setSessionEnded(res.kind === "unauthorized");
      setPhase({ kind: "error", detail: failureDetail(res) });
      return;
    }
    setPhase(
      res.data.item
        ? { kind: "ready", item: res.data.item }
        : { kind: "missing" },
    );
  }, [id]);
  useEffect(() => {
    void load();
    return () => {
      gen.current++;
    };
  }, [load]);

  if (phase.kind === "ready") return <Batches item={phase.item} />;
  return (
    <main>
      <h1>Batches</h1>
      {phase.kind === "loading" ? <p role="status">Loading...</p> : null}
      {phase.kind === "missing" ? <p>Item not found</p> : null}
      {phase.kind === "error" ? (
        <div>
          {sessionEnded ? <SessionEnded /> : null}
          <p role="alert">Could not load the batches</p>
          {phase.detail ? <p role="alert">{phase.detail}</p> : null}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}
    </main>
  );
}

function Batches({ item }: { item: StoredItem }) {
  const table = useTable<Batch>(`/api/admin/items/${item.id}/batches`, OPTIONS);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [topErrors, setTopErrors] = useState<string[]>([]);
  const [sessionEnded, setSessionEnded] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const formRef = useRef<FormState | null>(null);
  formRef.current = form;
  const tableRef = useRef(table);
  tableRef.current = table;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The rows changed (a reload, another page, a filter): close or rewind the form
  useEffect(() => {
    if (table.phase === "loading") return;
    setForm((f) => reconcile(f, table.rows));
  }, [table.rows, table.phase]);

  const clearMessages = () => {
    setSuccess(null);
    setTopErrors([]);
  };

  function openForm(batchId: string) {
    if (busyRef.current) return;
    clearMessages();
    setForm({
      batchId,
      category: null,
      change: "",
      reason: "",
      submitted: false,
      step: "fields",
      adjustmentId: crypto.randomUUID(),
      unknown: false,
      errors: [],
      notice: null,
      snapshot: null,
      value: null,
      preview: null,
    });
  }

  const patchForm = (patch: Partial<FormState>) =>
    setForm((f) => (f ? { ...f, ...patch, notice: null } : f));

  const batchOf = (f: FormState | null) =>
    f ? table.rows.find((b) => b.id === f.batchId) : undefined;

  async function review() {
    const f = formRef.current;
    const batch = batchOf(f);
    if (!f || !batch || busyRef.current) return;
    const checked = validateAdjustment(
      f,
      batch.quantityRemaining,
      batch.quantityPurchased,
    );
    if (Object.keys(checked.errors).length > 0 || checked.value === null) {
      setForm({ ...f, submitted: true, errors: [], notice: null });
      return;
    }
    const value = checked.value;
    busyRef.current = true;
    setBusy(true);
    try {
      // The table is paged, so the active batch after the change is worked out from the
      // item's two oldest approved batches with stock
      const res = await callApi<{ rows: OldestBatch[] }>(
        "GET",
        `/api/admin/items/${item.id}/batches/oldest`,
      );
      if (!mounted.current) return;
      if (!res.ok || !Array.isArray(res.data.rows)) {
        if (!res.ok && res.kind === "unauthorized") setSessionEnded(true);
        setForm({
          ...f,
          submitted: true,
          errors: ["Could not check the batches. Try again."],
          notice: null,
        });
        return;
      }
      setSessionEnded(false);
      const others: PreviewBatch[] = res.data.rows
        .filter((o) => o.id !== batch.id)
        .map((o) => ({
          id: o.id,
          status: "queued",
          approvedAt: o.approvedAt,
          quantityRemaining: o.quantityRemaining,
        }));
      const target: PreviewBatch = {
        id: batch.id,
        status: batch.status,
        approvedAt: batch.approvedAt,
        quantityRemaining: batch.quantityRemaining,
      };
      setForm({
        ...f,
        submitted: true,
        step: "preview",
        errors: [],
        notice: null,
        snapshot: { remaining: batch.quantityRemaining, status: batch.status },
        value,
        preview: computePreview([...others, target], batch.id, value),
      });
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function cancel() {
    const f = formRef.current;
    if (!f || busyRef.current) return;
    setForm(null);
    if (f.unknown) tableRef.current.reload();
  }

  async function confirm() {
    const f = formRef.current;
    // A ref, not state: two clicks in the same frame send one request
    if (busyRef.current || !f || f.step !== "preview") return;
    if (f.category === null || f.value === null) return;
    busyRef.current = true;
    setBusy(true);
    clearMessages();
    try {
      const res = await callApi<{ done: true }>(
        "POST",
        "/api/admin/batches/adjust",
        {
          batch_id: f.batchId,
          quantity_change: f.value,
          category: f.category,
          reason: f.reason.trim(),
          adjustment_id: f.adjustmentId,
        },
      );
      if (!mounted.current) return;
      if (res.ok) {
        setSessionEnded(false);
        setForm(null);
        setSuccess(
          `Adjusted batch ${batchLabel(f.batchId)}: ${signed(f.value)}`,
        );
        tableRef.current.reload();
        return;
      }
      const mapped = mapAdjustError(res);
      switch (mapped.outcome) {
        case "session":
          setSessionEnded(true);
          break;
        case "keep":
          setForm((cur) => (cur ? { ...cur, errors: mapped.messages } : cur));
          break;
        case "unknown":
          setForm((cur) =>
            cur ? { ...cur, unknown: true, errors: mapped.messages } : cur,
          );
          break;
        case "close":
          setForm(null);
          setTopErrors(mapped.messages);
          tableRef.current.reload();
          break;
        case "fields":
          setForm((cur) =>
            cur
              ? {
                  ...cur,
                  step: "fields",
                  submitted: true,
                  errors: mapped.messages,
                }
              : cur,
          );
          tableRef.current.reload();
          break;
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const columns: Column<Batch>[] = [
    { sortKey: "batch", header: "Batch", cell: (b) => batchLabel(b.id) },
    { sortKey: "status", header: "Status", cell: (b) => STATUS_WORD[b.status] },
    {
      sortKey: "approved",
      header: "Approved",
      cell: (b) =>
        b.approvedAt === null
          ? "Not approved yet"
          : formatDateTime(b.approvedAt),
    },
    { sortKey: "cost", header: "Cost", cell: (b) => formatGhs(b.costPrice) },
    {
      sortKey: "selling",
      header: "Selling price",
      cell: (b) => formatGhs(b.sellingPrice),
    },
    {
      sortKey: "purchased",
      header: "Purchased",
      cell: (b) => b.quantityPurchased,
    },
    {
      sortKey: "remaining",
      header: "Remaining",
      cell: (b) => b.quantityRemaining,
    },
    {
      header: "Actions",
      cell: (b) =>
        b.approvedAt === null ? null : (
          <button
            type="button"
            disabled={busy}
            aria-label={`Adjust stock for batch ${batchLabel(b.id)}`}
            onClick={() => openForm(b.id)}
          >
            Adjust stock
          </button>
        ),
    },
  ];

  const status = table.filters.status ?? "";
  const empty =
    status === "depleted"
      ? "No depleted batches"
      : status === "all"
        ? "No batches yet"
        : "No batches with stock";

  return (
    <main>
      <h1>Batches</h1>
      <p className="label">{`${item.name} (${item.unit})`}</p>
      {item.active ? null : <p className="tag">Inactive</p>}
      <p>
        <Link href={`/items/${item.id}`}>Back to item</Link>
      </p>
      <div role="status" aria-live="polite">
        {success === null ? null : (
          <p className="notice">
            <span>{success}</span>{" "}
            <button type="button" onClick={() => setSuccess(null)}>
              Dismiss
            </button>
          </p>
        )}
      </div>
      {sessionEnded ? <SessionEnded /> : null}
      {topErrors.map((m) => (
        <p key={m} role="alert">
          {m}
        </p>
      ))}
      <FilterBar table={table}>
        <SelectFilter
          label="Show"
          value={status}
          options={[
            { value: "", label: "Live" },
            { value: "depleted", label: "Depleted" },
            { value: "all", label: "All" },
          ]}
          onChange={(v) => table.setFilters({ status: v })}
        />
      </FilterBar>
      <TableView
        table={table}
        columns={columns}
        rowKey={(b) => b.id}
        label="Batches"
        failText="Could not load the batches"
        empty={empty}
        after={(b) => (
          <>
            {form && form.batchId === b.id ? (
              <AdjustForm
                form={form}
                batch={b}
                busy={busy}
                onChange={patchForm}
                onReview={() => void review()}
                onEdit={() => patchForm({ step: "fields", errors: [] })}
                onCancel={cancel}
                onConfirm={() => void confirm()}
              />
            ) : null}
            <History items={b.adjustments} />
          </>
        )}
      />
    </main>
  );
}
