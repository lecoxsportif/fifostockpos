import { rpc } from "../data/server";
import { badInput, badResponse } from "../data/types";
import {
  ITEMS_RPC,
  REPORT_RPC,
  ReportParseError,
  checkRange,
  parseChart,
  parseItems,
  parseTotals,
  type ItemRow,
  type Period,
  type ReportRow,
} from "./model";

export interface ReportAnswer {
  /** Null when only the chart was asked for */
  totals: ReportRow | null;
  chart: ReportRow[];
  items: ItemRow[] | null;
}

const PERIODS: readonly string[] = ["day", "week", "month"];

/**
 * The three calls of the phone (#43): `range` totals, the chosen period for the chart and the
 * items. They succeed together or the whole answer fails. The query comes from the browser, so
 * the dates are checked here too, and an invalid one sends nothing to the database.
 * `part=chart` asks for the chart only (a changed period).
 */
export async function report(
  token: string,
  query: URLSearchParams,
): Promise<ReportAnswer> {
  const period = query.get("period") ?? "";
  const part = query.get("part");
  const range = checkRange(
    query.get("from") ?? "",
    query.get("to") ?? "",
  ).range;
  if (!range || !PERIODS.includes(period)) throw badInput();
  if (part !== null && part !== "chart") throw badInput();
  const dates = { start_date: range.from, end_date: range.to };
  const post = async (name: string, body: object) =>
    (await rpc(token, name, body)).text;
  try {
    if (part === "chart") {
      const chart = await post(REPORT_RPC, {
        period: period as Period,
        ...dates,
      });
      return { totals: null, chart: parseChart(chart), items: null };
    }
    const [totals, chart, items] = await Promise.all([
      post(REPORT_RPC, { period: "range", ...dates }),
      post(REPORT_RPC, { period: period as Period, ...dates }),
      post(ITEMS_RPC, dates),
    ]);
    return {
      totals: parseTotals(totals),
      chart: parseChart(chart),
      items: parseItems(items),
    };
  } catch (e) {
    if (e instanceof ReportParseError) throw badResponse();
    throw e;
  }
}
