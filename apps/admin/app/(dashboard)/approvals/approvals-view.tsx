"use client";

import { useRef, useState } from "react";
import {
  barcodeLine,
  buyerLabel,
  capturedLine,
  flagLine,
  formatClock,
  isNewItem,
  itemLabel,
  mapActionError,
  modeLabel,
  quantityLine,
  submittedLine,
  totalPaidLine,
  unitCostLine,
  type ActionKind,
} from "../../lib/approvals/format";
import { gpsLine } from "../../lib/approvals/gps";
import { computeMargin } from "../../lib/approvals/margin";
import type { QueueRow } from "../../lib/approvals/queue";
import { useApprovalsQueue } from "../../lib/approvals/use-approvals-queue";
import { REJECT_REASON_MAX } from "../../lib/constants";
import { callApi } from "../../lib/data/client";
import { formatGhs, parseGhs } from "../../lib/money/ghs";
import { PhotoView } from "../../lib/ui/photo-view";
import { SessionEnded } from "../../lib/ui/session-ended";

/** What the Admin has typed on one card. Held in the page, in memory only. */
interface Draft {
  price: string;
  /** Show the price error even for an empty field (`Approve` was clicked). */
  priceTouched: boolean;
  rejectOpen: boolean;
  reason: string;
}

const EMPTY: Draft = {
  price: "",
  priceTouched: false,
  rejectOpen: false,
  reason: "",
};

const hasDraft = (d: Draft | undefined) =>
  d !== undefined && (d.price !== "" || d.rejectOpen);

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  const rest = { ...map };
  delete rest[id];
  return rest;
}

/** `/approvals`: the pending purchases, oldest first, with approve and reject. */
export function ApprovalsView() {
  const [drafts, setDraftsState] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<Record<string, ActionKind>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const draftsRef = useRef(drafts);

  const patch = (id: string, change: Partial<Draft>) => {
    draftsRef.current = {
      ...draftsRef.current,
      [id]: { ...(draftsRef.current[id] ?? EMPTY), ...change },
    };
    setDraftsState(draftsRef.current);
  };
  const clearCard = (id: string) => {
    draftsRef.current = without(draftsRef.current, id);
    setDraftsState(draftsRef.current);
    setCardErrors((e) => without(e, id));
  };
  const setCardError = (id: string, message: string | null) =>
    setCardErrors((e) =>
      message === null ? without(e, id) : { ...e, [id]: message },
    );

  const queue = useApprovalsQueue({
    paused: sessionEnded,
    onFail: (f) => {
      if (f.kind === "unauthorized") setSessionEnded(true);
    },
    onVanished: (rows) => {
      // A row the Admin had typed into that someone else actioned: say so.
      const touched = rows.filter((r) => hasDraft(draftsRef.current[r.id]));
      for (const r of rows) clearCard(r.id);
      const last = touched[touched.length - 1];
      if (last) setResult(`Already actioned: ${last.item.name}`);
    },
  });

  async function act(
    row: QueueRow,
    kind: ActionKind,
    body: Record<string, unknown>,
    done: string,
  ) {
    // A ref, not state: two clicks in the same frame still send one request.
    if (!queue.begin(row.id)) return;
    setBusy((b) => ({ ...b, [row.id]: kind }));
    setCardError(row.id, null);
    try {
      const r = await callApi("POST", "/api/admin/approvals/action", {
        id: row.id,
        kind,
        ...body,
      });
      if (r.ok) {
        queue.drop(row.id);
        clearCard(row.id);
        setResult(done);
        return;
      }
      const outcome = mapActionError(r, kind);
      if (outcome.session) {
        setSessionEnded(true);
      } else if (outcome.remove) {
        queue.drop(row.id);
        clearCard(row.id);
        setResult(outcome.message);
      } else {
        setCardError(row.id, outcome.message);
      }
    } finally {
      queue.end(row.id);
      setBusy((b) => without(b, row.id));
    }
  }

  const approve = (row: QueueRow) => {
    const parsed = parseGhs(
      (draftsRef.current[row.id] ?? EMPTY).price,
      "selling price",
    );
    if (!parsed.ok) {
      patch(row.id, { priceTouched: true });
      return;
    }
    void act(
      row,
      "approve",
      { sellingPrice: parsed.pesewas },
      `Approved ${row.item.name} at ${formatGhs(parsed.pesewas)}`,
    );
  };

  const confirmReject = (row: QueueRow) => {
    const reason = (draftsRef.current[row.id] ?? EMPTY).reason.trim();
    if (reason === "") {
      setCardError(row.id, "Enter a reason");
      return;
    }
    void act(row, "reject", { reason }, `Rejected ${row.item.name}`);
  };

  const count =
    queue.total > queue.rows.length
      ? `Showing the oldest ${queue.rows.length} of ${queue.total} waiting`
      : `${queue.total} waiting`;

  return (
    <main>
      <h1>Approvals</h1>
      {sessionEnded ? <SessionEnded /> : null}
      <div aria-live="polite">
        {result === null ? null : (
          <div className="notice">
            <span>{result}</span>{" "}
            <button type="button" onClick={() => setResult(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      {queue.phase === "loading" ? <p role="status">Loading...</p> : null}
      {queue.phase === "error" ? (
        <div>
          <p role="alert">Could not load submissions</p>
          <button type="button" onClick={queue.retry}>
            Try again
          </button>
        </div>
      ) : null}
      {queue.phase === "ready" ? (
        <div className="stack">
          {queue.rows.length === 0 && queue.total === 0 ? (
            <p>nothing waiting</p>
          ) : (
            <p>{count}</p>
          )}
          {queue.refreshFailed && queue.lastOk ? (
            <p role="alert">{`Could not refresh. Showing the list from ${formatClock(queue.lastOk)}.`}</p>
          ) : null}
          {queue.rows.map((row) => (
            <ApprovalCard
              key={row.id}
              row={row}
              draft={drafts[row.id] ?? EMPTY}
              busy={busy[row.id]}
              error={cardErrors[row.id]}
              onSessionEnded={() => setSessionEnded(true)}
              onPrice={(price) => {
                setCardError(row.id, null);
                patch(row.id, { price });
              }}
              onApprove={() => approve(row)}
              onOpenReject={() => patch(row.id, { rejectOpen: true })}
              onReason={(reason) => {
                setCardError(row.id, null);
                patch(row.id, { reason });
              }}
              onConfirmReject={() => confirmReject(row)}
              onCancel={() => {
                setCardError(row.id, null);
                patch(row.id, { rejectOpen: false, reason: "" });
              }}
            />
          ))}
          {queue.lastOk ? (
            <p>{`Updated ${formatClock(queue.lastOk)}`}</p>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

function ApprovalCard({
  row,
  draft,
  busy,
  error,
  onSessionEnded,
  onPrice,
  onApprove,
  onOpenReject,
  onReason,
  onConfirmReject,
  onCancel,
}: {
  row: QueueRow;
  draft: Draft;
  busy: ActionKind | undefined;
  error: string | undefined;
  onSessionEnded: () => void;
  onPrice: (text: string) => void;
  onApprove: () => void;
  onOpenReject: () => void;
  onReason: (text: string) => void;
  onConfirmReject: () => void;
  onCancel: () => void;
}) {
  const makola = row.mode === "makola";
  const parsed = parseGhs(draft.price, "selling price");
  const margin = parsed.ok ? computeMargin(row.unitCost, parsed.pesewas) : null;
  const priceId = `price-${row.id}`;
  const reasonId = `reason-${row.id}`;
  return (
    <article
      className={makola ? "card card-photo" : "card"}
      data-testid={`approval-${row.id}`}
    >
      {makola ? (
        <div className="card-photo-column">
          <PhotoView
            path={row.photoPath}
            itemName={row.item.name}
            onSessionEnded={onSessionEnded}
          />
        </div>
      ) : null}
      <div className="card-body">
        <p className="label">{modeLabel(row.mode)}</p>
        <p>{buyerLabel(row.buyerId)}</p>
        <p className="item-line">
          <strong>{itemLabel(row.item.name, row.item.unit)}</strong>
          {isNewItem(row.item) ? <span className="tag">new item</span> : null}
        </p>
        <p>{quantityLine(row.quantity)}</p>
        {makola && row.totalPaid !== null ? (
          <>
            <p>{totalPaidLine(row.totalPaid)}</p>
            <p>{unitCostLine(row.unitCost, true)}</p>
          </>
        ) : (
          <>
            <p>{unitCostLine(row.unitCost, false)}</p>
            <p>{barcodeLine(row.item.barcode)}</p>
          </>
        )}
        <p>{submittedLine(row.createdAt)}</p>
        <p>{capturedLine(row.capturedAt)}</p>
        <p>{gpsLine(row.gps?.latitude, row.gps?.longitude)}</p>
        {row.flag ? (
          <p role="alert" className="flag-line">
            {flagLine(row.flag.details)}
          </p>
        ) : null}

        <label htmlFor={priceId}>Selling price (GHS)</label>
        <input
          id={priceId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={draft.price}
          onChange={(e) => onPrice(e.target.value)}
          disabled={busy !== undefined}
        />
        {!parsed.ok && (draft.price.trim() !== "" || draft.priceTouched) ? (
          <p role="alert" className="field-error">
            {parsed.error}
          </p>
        ) : null}
        {margin ? (
          <div>
            <p>{margin.perUnit}</p>
            <p>{margin.percent}</p>
            {margin.warning ? <p role="alert">{margin.warning}</p> : null}
          </div>
        ) : null}

        {draft.rejectOpen ? (
          <div className="stack">
            <label htmlFor={reasonId}>Reason for rejecting</label>
            <textarea
              id={reasonId}
              maxLength={REJECT_REASON_MAX}
              value={draft.reason}
              onChange={(e) => onReason(e.target.value)}
              disabled={busy !== undefined}
            />
            <div className="actions">
              <button
                type="button"
                disabled={busy !== undefined}
                onClick={onConfirmReject}
              >
                Confirm reject
              </button>
              <button
                type="button"
                disabled={busy !== undefined}
                onClick={onCancel}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="actions">
          <button
            type="button"
            disabled={busy !== undefined}
            onClick={onApprove}
          >
            {busy === "approve" ? "Approving..." : "Approve"}
          </button>
          <button
            type="button"
            disabled={busy !== undefined}
            onClick={onOpenReject}
          >
            {busy === "reject" ? "Rejecting..." : "Reject"}
          </button>
        </div>
      </div>
    </article>
  );
}
