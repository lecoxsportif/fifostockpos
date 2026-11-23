import { raw, toCsv, type Cell } from "../csv";
import { ghsPlain } from "../money/plain";
import type { ItemRow, Range, ReportRow } from "./model";

/** A money column pair: `<name>_pesewas` (the integer the server sent) and `<name>_ghs`. */
const money = (pesewas: number): Cell[] => [pesewas, raw(ghsPlain(pesewas))];

/** The one `range` row, with the typed dates as period start and end. */
export const totalsCsv = (range: Range, t: ReportRow) =>
  toCsv(
    [
      "period_start",
      "period_end",
      "revenue_pesewas",
      "revenue_ghs",
      "refunds_pesewas",
      "refunds_ghs",
      "cogs_pesewas",
      "cogs_ghs",
      "gross_profit_pesewas",
      "gross_profit_ghs",
      "margin_percent",
      "cash_pesewas",
      "cash_ghs",
      "card_pesewas",
      "card_ghs",
      "mobile_money_pesewas",
      "mobile_money_ghs",
      "oversold_units",
    ],
    [
      [
        range.from,
        range.to,
        ...money(t.revenue),
        ...money(t.refunds),
        ...money(t.cogs),
        ...money(t.grossProfit),
        t.marginPercent,
        ...money(t.cash),
        ...money(t.card),
        ...money(t.mobileMoney),
        t.oversoldUnits,
      ],
    ],
  );

export const periodsCsv = (chart: readonly ReportRow[]) =>
  toCsv(
    [
      "period_start",
      "period_end",
      "revenue_pesewas",
      "revenue_ghs",
      "gross_profit_pesewas",
      "gross_profit_ghs",
      "margin_percent",
      "oversold_units",
    ],
    chart.map((r) => [
      r.periodStart,
      r.periodEnd,
      ...money(r.revenue),
      ...money(r.grossProfit),
      r.marginPercent,
      r.oversoldUnits,
    ]),
  );

/** `items` in the order shown on screen. */
export const itemsCsv = (items: readonly ItemRow[]) =>
  toCsv(
    [
      "name",
      "unit",
      "active",
      "quantity_sold",
      "revenue_pesewas",
      "revenue_ghs",
      "cogs_pesewas",
      "cogs_ghs",
      "gross_profit_pesewas",
      "gross_profit_ghs",
      "margin_percent",
      "oversold_units",
    ],
    items.map((i) => [
      i.name,
      i.unit,
      i.active,
      i.quantitySold,
      ...money(i.revenue),
      ...money(i.cogs),
      ...money(i.grossProfit),
      i.marginPercent,
      i.oversoldUnits,
    ]),
  );

const span = (r: Range) => `${r.from}_to_${r.to}`;
export const totalsFile = (r: Range) => `report-totals-${span(r)}.csv`;
export const periodsFile = (r: Range) => `report-periods-${span(r)}.csv`;
export const itemsFile = (r: Range) => `report-items-${span(r)}.csv`;
