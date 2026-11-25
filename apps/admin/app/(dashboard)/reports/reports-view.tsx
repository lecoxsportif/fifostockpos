"use client";

import { useMemo, useState } from "react";
import { downloadCsv } from "../../lib/download";
import { formatGhs } from "../../lib/money/ghs";
import {
  itemsCsv,
  itemsFile,
  periodsCsv,
  periodsFile,
  totalsCsv,
  totalsFile,
} from "../../lib/reports/csv";
import {
  MAX_DAY,
  MIN_DAY,
  PERIODS,
  SORTS,
  barPercents,
  bucketLabel,
  checkRange,
  currentMonth,
  formatMargin,
  itemOversold,
  oversoldNotice,
  sortItems,
  type ItemRow,
  type Period,
  type Range,
  type ReportRow,
  type SortMode,
} from "../../lib/reports/model";
import { useReport, type Shown } from "../../lib/reports/use-report";
import { PrintButton } from "../../lib/ui/print-button";
import { PrintHeader } from "../../lib/ui/print-header";
import { SessionEnded } from "../../lib/ui/session-ended";

/** Keeps the old object when nothing changed, so an equal range does not reload. */
const same = (a: Range, b: Range) => a.from === b.from && a.to === b.to;

/**
 * `/reports`: totals, a chart and an item table for a date range. Every figure is the
 * server's; nothing here adds, subtracts or averages (only the bar length is computed).
 */
export function ReportsView() {
  const initial = useMemo(() => currentMonth(new Date()), []);
  const [fromText, setFromText] = useState(initial.from);
  const [toText, setToText] = useState(initial.to);
  // The last valid range: a typo never changes the report.
  const [range, setRange] = useState<Range>(initial);
  const [period, setPeriod] = useState<Period>("day");
  const [sort, setSort] = useState<SortMode>("default");
  const check = checkRange(fromText, toText);
  const state = useReport(range, period);

  const type = (from: string, to: string) => {
    setFromText(from);
    setToText(to);
    const next = checkRange(from, to).range;
    if (next) setRange((old) => (same(old, next) ? old : next));
  };

  const shown = state.shown;
  const printLine = `${shown?.range.from ?? range.from} to ${shown?.range.to ?? range.to}, by ${shown?.period ?? period}`;

  return (
    <main>
      <PrintHeader title="Reports" line={printLine} />
      <h1 className="no-print">Reports</h1>
      {state.sessionEnded ? <SessionEnded /> : null}
      <div className="controls no-print">
        <fieldset className="radio-row">
          <legend>Period</legend>
          {PERIODS.map((p) => (
            <label key={p.value} className="radio">
              <input
                type="radio"
                name="period"
                checked={period === p.value}
                onChange={() => setPeriod(p.value)}
              />
              {p.label}
            </label>
          ))}
        </fieldset>
        <div>
          <label htmlFor="report-from">From</label>
          <input
            id="report-from"
            type="date"
            min={MIN_DAY}
            max={MAX_DAY}
            value={fromText}
            aria-invalid={check.fromError ? true : undefined}
            onChange={(e) => type(e.target.value, toText)}
          />
          {check.fromError ? (
            <p role="alert" className="field-error">
              {check.fromError}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="report-to">To</label>
          <input
            id="report-to"
            type="date"
            min={MIN_DAY}
            max={MAX_DAY}
            value={toText}
            aria-invalid={check.toError ? true : undefined}
            onChange={(e) => type(fromText, e.target.value)}
          />
          {check.toError ? (
            <p role="alert" className="field-error">
              {check.toError}
            </p>
          ) : null}
        </div>
      </div>
      <div className="actions no-print">
        <button type="button" onClick={state.reload}>
          Refresh
        </button>
        <button
          type="button"
          disabled={!shown}
          onClick={() =>
            shown &&
            downloadCsv(
              totalsFile(shown.range),
              totalsCsv(shown.range, shown.report.totals),
            )
          }
        >
          Download totals CSV
        </button>
        <PrintButton />
      </div>
      {state.phase === "loading" ? <p role="status">Loading...</p> : null}
      {state.phase === "error" || (state.phase === "ready" && !shown) ? (
        <div>
          <p role="alert">Could not load the report</p>
          <button type="button" onClick={state.retry} className="no-print">
            Try again
          </button>
        </div>
      ) : null}
      {state.phase === "ready" && shown ? (
        <div className="stack">
          {state.refreshFailed ? (
            <p role="alert">Could not refresh. Showing the last report</p>
          ) : null}
          <Results shown={shown} sort={sort} onSort={setSort} />
        </div>
      ) : null}
    </main>
  );
}

function Results({
  shown,
  sort,
  onSort,
}: {
  shown: Shown;
  sort: SortMode;
  onSort: (s: SortMode) => void;
}) {
  const { report, range, period } = shown;
  const notice = oversoldNotice(report.totals.oversoldUnits);
  const empty = report.items.length === 0;
  return (
    <div className="stack">
      {notice ? (
        <p role="status" className="notice">
          {notice}
        </p>
      ) : null}
      <Totals row={report.totals} />
      {empty ? (
        <p role="status">no sales in this period</p>
      ) : (
        <>
          <Chart chart={report.chart} period={period} range={range} />
          <Items
            items={report.items}
            sort={sort}
            onSort={onSort}
            range={range}
          />
        </>
      )}
    </div>
  );
}

function Totals({ row }: { row: ReportRow }) {
  const lines: Array<[string, string]> = [
    ["Revenue", formatGhs(row.revenue)],
    ["Refunds", formatGhs(row.refunds)],
    ["COGS", formatGhs(row.cogs)],
    ["Gross profit", formatGhs(row.grossProfit)],
    ["Margin", formatMargin(row.marginPercent)],
    ["Shrinkage", formatGhs(row.shrinkage)],
    ["Profit after shrinkage", formatGhs(row.profitAfterShrinkage)],
    ["Damaged", formatGhs(row.shrinkageDamaged)],
    ["Missing", formatGhs(row.shrinkageMissing)],
    ["Found", formatGhs(row.shrinkageFound)],
    ["Other", formatGhs(row.shrinkageOther)],
    ["Cash", formatGhs(row.cash)],
    ["Card", formatGhs(row.card)],
    ["Mobile Money", formatGhs(row.mobileMoney)],
  ];
  return (
    <section aria-labelledby="totals-heading">
      <h2 id="totals-heading">Totals</h2>
      <table className="totals">
        <tbody>
          {lines.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** One bar: its length is a percent of the widest; a negative one is outlined, not filled. */
function Bar({ percent, negative }: { percent: number; negative: boolean }) {
  return (
    <svg
      className="bar-svg"
      width="100%"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      {percent > 0 ? (
        <rect
          className={negative ? "bar bar-negative" : "bar"}
          x="0"
          y="0"
          width={`${percent}%`}
          height="14"
        />
      ) : null}
    </svg>
  );
}

function Chart({
  chart,
  period,
  range,
}: {
  chart: ReportRow[];
  period: Period;
  range: Range;
}) {
  const percents = useMemo(() => barPercents(chart), [chart]);
  return (
    <section aria-labelledby="chart-heading">
      <h2 id="chart-heading">Over time</h2>
      <div className="actions no-print">
        <button
          type="button"
          onClick={() => downloadCsv(periodsFile(range), periodsCsv(chart))}
        >
          Download periods CSV
        </button>
      </div>
      <div
        className="table-scroll"
        role="region"
        aria-label="Revenue and gross profit over time"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Revenue</th>
              <th scope="col">Gross profit</th>
              <th scope="col">Shrinkage</th>
              <th scope="col">Profit after shrinkage</th>
            </tr>
          </thead>
          <tbody>
            {chart.map((r, i) => {
              const [rev, profit] = percents[i] as [number, number];
              return (
                <tr key={`${r.periodStart}-${i}`}>
                  <th scope="row">{bucketLabel(period, r)}</th>
                  <td>
                    <Bar percent={rev} negative={r.revenue < 0} />
                    <span>{formatGhs(r.revenue)}</span>
                  </td>
                  <td>
                    <Bar percent={profit} negative={r.grossProfit < 0} />
                    <span>{formatGhs(r.grossProfit)}</span>
                  </td>
                  <td>{formatGhs(r.shrinkage)}</td>
                  <td>{formatGhs(r.profitAfterShrinkage)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {period === "day" ? null : (
        <p>
          Weeks and months at the edge of the range count only the days you
          chose
        </p>
      )}
    </section>
  );
}

function Items({
  items,
  sort,
  onSort,
  range,
}: {
  items: ItemRow[];
  sort: SortMode;
  onSort: (s: SortMode) => void;
  range: Range;
}) {
  const sorted = useMemo(() => sortItems(items, sort), [items, sort]);
  return (
    <section aria-labelledby="items-heading">
      <h2 id="items-heading">Items</h2>
      <div className="actions no-print">
        <fieldset className="radio-row">
          <legend>Sort</legend>
          {SORTS.map((s) => (
            <label key={s.value} className="radio">
              <input
                type="radio"
                name="sort"
                checked={sort === s.value}
                onChange={() => onSort(s.value)}
              />
              {s.label}
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          onClick={() => downloadCsv(itemsFile(range), itemsCsv(sorted))}
        >
          Download items CSV
        </button>
      </div>
      <div
        className="table-scroll"
        role="region"
        aria-label="Items sold"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Unit</th>
              <th scope="col">Sold</th>
              <th scope="col">Revenue</th>
              <th scope="col">Gross profit</th>
              <th scope="col">Margin</th>
              <th scope="col">Shrinkage</th>
              <th scope="col">Profit after shrinkage</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((i) => (
              <tr key={i.id}>
                <th scope="row">
                  {i.name}
                  {i.active ? null : <span className="tag">Inactive</span>}
                  {i.oversoldUnits > 0 ? (
                    <p>{itemOversold(i.oversoldUnits)}</p>
                  ) : null}
                </th>
                <td>{i.unit}</td>
                <td>{String(i.quantitySold)}</td>
                <td>{formatGhs(i.revenue)}</td>
                <td>{formatGhs(i.grossProfit)}</td>
                <td>{formatMargin(i.marginPercent)}</td>
                <td>{formatGhs(i.shrinkage)}</td>
                <td>{formatGhs(i.profitAfterShrinkage)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
