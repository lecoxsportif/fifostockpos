"use client";

import { useEffect, useRef, useState } from "react";
import { downloadCsv } from "../../../lib/download";
import { shoppingCsv, shoppingFile } from "../../../lib/stock/csv";
import type { ShoppingRow } from "../../../lib/stock/lists";
import { shoppingText, utcDate } from "../../../lib/stock/share-text";
import {
  ListFrame,
  StockLinks,
  countLine,
} from "../../../lib/stock/stock-parts";
import { useStockList } from "../../../lib/stock/use-stock-list";
import { PrintButton } from "../../../lib/ui/print-button";
import { PrintHeader } from "../../../lib/ui/print-header";

const COPIED_MS = 3000;

/** `/stock/shopping-list`: what to buy to reach each target, with Copy list. */
export function ShoppingView() {
  const list = useStockList<ShoppingRow>("/api/admin/stock/shopping");
  const [message, setMessage] = useState<"copied" | "failed" | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref, not state: two clicks in the same frame write once.
  const writing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  // The message belongs to the list that was copied: a new list clears it.
  useEffect(() => {
    clearTimer();
    setMessage(null);
  }, [list.rows]);
  useEffect(() => clearTimer, []);

  const copy = async () => {
    if (writing.current || list.rows.length === 0) return;
    writing.current = true;
    setBusy(true);
    clearTimer();
    setMessage(null);
    try {
      await navigator.clipboard.writeText(shoppingText(list.rows, new Date()));
      setMessage("copied");
      timer.current = setTimeout(() => setMessage(null), COPIED_MS);
    } catch {
      // No clipboard (insecure context) or permission denied
      setMessage("failed");
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const empty = list.rows.length === 0;
  return (
    <main>
      <PrintHeader
        title="Shopping list"
        line={`As of ${utcDate(new Date())}`}
      />
      <h1 className="no-print">Shopping list</h1>
      <StockLinks current="/stock/shopping-list" />
      <div className="actions no-print">
        <button type="button" onClick={list.reload}>
          Refresh
        </button>
        <button
          type="button"
          disabled={list.phase !== "ready" || empty || busy}
          onClick={() => void copy()}
        >
          Copy list
        </button>
        <button
          type="button"
          disabled={list.phase !== "ready"}
          onClick={() =>
            downloadCsv(shoppingFile(new Date()), shoppingCsv(list.rows))
          }
        >
          Download CSV
        </button>
        <PrintButton />
      </div>
      <p role="status" className="no-print">
        {message === "copied" ? "Copied" : ""}
      </p>
      {message === "failed" ? (
        <p role="alert">Could not copy. Select the list and copy it by hand.</p>
      ) : null}
      <ListFrame list={list} failText="Could not load the list">
        <p>{countLine(list.rows.length)}</p>
        {empty ? (
          <p>Nothing to buy</p>
        ) : (
          <div
            className="table-scroll selectable"
            role="region"
            aria-label="Shopping list items"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Buy</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Target</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{r.unit}</td>
                    <td>{r.quantityNeeded}</td>
                    <td>{r.totalStock}</td>
                    <td>{r.targetStock}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListFrame>
    </main>
  );
}
