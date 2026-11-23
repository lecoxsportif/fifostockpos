"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { TABLE_SEARCH_DEBOUNCE_MS, TABLE_SEARCH_MAX } from "../constants";
import { formatClock } from "../approvals/format";
import { countLine } from "../table/params";
import type { TableController } from "../table/use-table";
import { SessionEnded } from "./session-ended";

export interface Column<T> {
  /** The sort key of the table's spec; leave out for a column that cannot be sorted */
  sortKey?: string;
  header: string;
  cell: (row: T) => ReactNode;
}

/**
 * The shared list table (Items, Batches, Shifts, Users, Audit): sortable headers, count line,
 * pager, and the loading, failure and session notices. A few dozen lines of plain React.
 */
export function TableView<T>({
  table,
  columns,
  rowKey,
  label,
  failText,
  empty,
  rowClass,
  after,
  retryLabel = "Try again",
  refreshLabel = "Refresh",
}: {
  table: TableController<T>;
  columns: Column<T>[];
  rowKey: (row: T, index: number) => string;
  /** The accessible name of the table */
  label: string;
  /** `Could not load ...` */
  failText: string;
  /** The text when there is nothing to show */
  empty: string;
  rowClass?: (row: T) => string | undefined;
  /** A full-width row under a row (a history, a form) */
  after?: (row: T) => ReactNode;
  /** The text of the button after a failed first load */
  retryLabel?: string;
  /** The text of the button that loads the same rows again */
  refreshLabel?: string;
}) {
  const { state } = table;
  return (
    <>
      {table.sessionEnded ? <SessionEnded /> : null}
      <div className="actions no-print">
        <button type="button" onClick={table.reload}>
          {refreshLabel}
        </button>
      </div>
      {table.forbidden ? (
        <p role="alert">You are not allowed to do this</p>
      ) : null}
      {!table.forbidden && table.phase === "loading" ? (
        <p role="status">Loading...</p>
      ) : null}
      {!table.forbidden && table.phase === "error" ? (
        <div>
          <p role="alert">{failText}</p>
          <button type="button" onClick={table.retry} className="no-print">
            {retryLabel}
          </button>
        </div>
      ) : null}
      {table.phase === "ready" ? (
        <>
          {table.refreshFailed && table.lastOk ? (
            <p role="alert">
              {`Could not refresh. Showing the rows from ${formatClock(table.lastOk)}.`}
            </p>
          ) : null}
          {table.total === 0 ? (
            <p>{empty}</p>
          ) : (
            <>
              <p>{countLine(table.page, table.total)}</p>
              <div
                className="table-scroll"
                role="region"
                aria-label={label}
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      {columns.map((c) => {
                        const sorted =
                          c.sortKey !== undefined && state.sort === c.sortKey;
                        return (
                          <th
                            key={c.header}
                            scope="col"
                            aria-sort={
                              sorted
                                ? state.dir === "asc"
                                  ? "ascending"
                                  : "descending"
                                : undefined
                            }
                          >
                            {c.sortKey === undefined ? (
                              c.header
                            ) : (
                              <button
                                type="button"
                                className="sort-button"
                                onClick={() => table.sortBy(c.sortKey!)}
                              >
                                {c.header}
                                {sorted ? (
                                  <span className="sort-marker">
                                    {state.dir === "asc"
                                      ? " (ascending)"
                                      : " (descending)"}
                                  </span>
                                ) : null}
                              </button>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, i) => (
                      <Fragment key={rowKey(row, i)}>
                        <tr className={rowClass?.(row)}>
                          {columns.map((c) => (
                            <td key={c.header}>{c.cell(row)}</td>
                          ))}
                        </tr>
                        {after ? (
                          <tr className="row-after">
                            <td colSpan={columns.length}>{after(row)}</td>
                          </tr>
                        ) : null}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              {table.pages > 1 ? <Pager table={table} /> : null}
            </>
          )}
          {table.lastOk ? (
            <p className="no-print">{`Updated ${formatClock(table.lastOk)}`}</p>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function Pager<T>({ table }: { table: TableController<T> }) {
  return (
    <nav aria-label="Pages" className="pager no-print">
      <button
        type="button"
        disabled={table.page <= 1}
        onClick={() => table.goTo(table.page - 1)}
      >
        Previous
      </button>
      <span>{`Page ${table.page} of ${table.pages}`}</span>
      <button
        type="button"
        disabled={table.page >= table.pages}
        onClick={() => table.goTo(table.page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

/** The filters above a table, with `Clear filters` (disabled while no filter is set). */
export function FilterBar<T>({
  table,
  children,
}: {
  table: TableController<T>;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label="Filters" className="controls no-print">
      {children}
      <button
        type="button"
        disabled={!table.filtered}
        onClick={table.clearFilters}
      >
        Clear filters
      </button>
    </div>
  );
}

/**
 * A search box: applied 300 ms after the last keystroke (at once on Enter or when cleared), the
 * text trimmed and cut to 100 characters. The typed text stays while the list reloads.
 */
export function SearchBox({
  label,
  value,
  onApply,
}: {
  label: string;
  /** The applied text (from the address) */
  value: string;
  onApply: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  const applied = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onApplyRef = useRef(onApply);
  onApplyRef.current = onApply;

  // The address changed by itself (Back, Clear filters, a copied link)
  useEffect(() => {
    if (value !== applied.current) {
      applied.current = value;
      setText(value);
    }
  }, [value]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const apply = (raw: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const v = raw.trim().slice(0, TABLE_SEARCH_MAX);
    if (v === applied.current) return;
    applied.current = v;
    onApplyRef.current(v);
  };

  return (
    <label>
      {label}
      <input
        type="search"
        value={text}
        maxLength={TABLE_SEARCH_MAX}
        autoComplete="off"
        onChange={(e) => {
          const t = e.target.value.slice(0, TABLE_SEARCH_MAX);
          setText(t);
          if (timer.current) clearTimeout(timer.current);
          if (t.trim() === "") apply("");
          else
            timer.current = setTimeout(
              () => apply(t),
              TABLE_SEARCH_DEBOUNCE_MS,
            );
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply(text);
        }}
      />
    </label>
  );
}

/** A select filter, applied at once; the chosen option is shown as text. */
export function SelectFilter({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
