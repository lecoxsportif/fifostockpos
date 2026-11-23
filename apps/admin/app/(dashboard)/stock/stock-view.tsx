"use client";

import { downloadCsv } from "../../lib/download";
import { lowStockCsv, lowStockFile } from "../../lib/stock/csv";
import type { AlertRow } from "../../lib/stock/lists";
import { utcDate } from "../../lib/stock/share-text";
import { ListFrame, StockLinks, countLine } from "../../lib/stock/stock-parts";
import { useStockList } from "../../lib/stock/use-stock-list";
import { PrintButton } from "../../lib/ui/print-button";
import { PrintHeader } from "../../lib/ui/print-header";

/** `/stock`: the items below their reorder threshold (the view decides, not the page). */
export function StockView() {
  const list = useStockList<AlertRow>("/api/admin/stock/low");
  return (
    <main>
      <PrintHeader title="Low stock" line={`As of ${utcDate(new Date())}`} />
      <h1 className="no-print">Low stock</h1>
      <StockLinks current="/stock" />
      <div className="actions no-print">
        <button type="button" onClick={list.reload}>
          Refresh
        </button>
        <button
          type="button"
          disabled={list.phase !== "ready"}
          onClick={() =>
            downloadCsv(lowStockFile(new Date()), lowStockCsv(list.rows))
          }
        >
          Download CSV
        </button>
        <PrintButton />
      </div>
      <ListFrame list={list} failText="Could not load the list">
        <p>{countLine(list.rows.length)}</p>
        {list.rows.length === 0 ? (
          <p>No items are running low</p>
        ) : (
          <div
            className="table-scroll"
            role="region"
            aria-label="Low stock items"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Reorder at</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{r.unit}</td>
                    <td>
                      {r.totalStock === 0 ? "Out of stock" : r.totalStock}
                    </td>
                    <td>{r.reorderThreshold}</td>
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
