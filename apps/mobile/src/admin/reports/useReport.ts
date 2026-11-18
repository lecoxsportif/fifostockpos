import { useCallback, useEffect, useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { useAdminConnection } from "../connection";
import { useActive } from "../flags/useActive";
import {
  ITEMS_PATH,
  REPORT_PATH,
  parseChart,
  parseItems,
  parseTotals,
  type Period,
  type Range,
  type Report,
} from "./model";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

export interface ReportState {
  /** `loading`: nothing to show yet (first load, new range, retry). */
  phase: "loading" | "error" | "ready";
  report: Report | null;
  /** The last load failed after a first success. */
  refreshFailed: boolean;
  retry(): void;
  /** Pull to refresh: asks for all three again. */
  reload(): void;
}

/**
 * The three report requests. Totals and items depend on the range; the chart also on the
 * period, so a new period asks for the chart only. The three succeed together or fail
 * together; only the newest answer counts. Loads while the screen is focused, in the
 * foreground and online; no timer.
 */
export function useReport(range: Range, period: Period): ReportState {
  const { status, reportError } = useAdminConnection();
  const active = useActive();
  const enabled = active && status === "online";

  const [phase, setPhase] = useState<ReportState["phase"]>("loading");
  const [report, setReport] = useState<Report | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const mounted = useRef(true);
  /** Bumped by every load: only the newest answer counts. */
  const gen = useRef(0);
  const loaded = useRef<Report | null>(null);
  const allInFlight = useRef(false);
  const asked = useRef<{ key: string; period: Period } | null>(null);
  const wasEnabled = useRef(false);
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;

  const post = useCallback(async (path: string, body: object) => {
    const res = await getAdminApi().request("POST", path, { body });
    return res.text();
  }, []);

  const run = useCallback(
    async (r: Range, p: Period, chartOnly: boolean, showLoading: boolean) => {
      const mine = ++gen.current;
      allInFlight.current = !chartOnly;
      if (showLoading) setPhase("loading");
      const chartBody = {
        period: p,
        start_date: r.from,
        end_date: r.to,
      };
      try {
        let next: Report;
        if (chartOnly && loaded.current) {
          const chart = parseChart(await post(REPORT_PATH, chartBody));
          next = { ...loaded.current, chart };
        } else {
          const [totals, chart, items] = await Promise.all([
            post(REPORT_PATH, { ...chartBody, period: "range" }),
            post(REPORT_PATH, chartBody),
            post(ITEMS_PATH, { start_date: r.from, end_date: r.to }),
          ]);
          next = {
            totals: parseTotals(totals),
            chart: parseChart(chart),
            items: parseItems(items),
          };
        }
        if (!mounted.current || mine !== gen.current) return;
        allInFlight.current = false;
        loaded.current = next;
        setReport(next);
        setPhase("ready");
        setRefreshFailed(false);
      } catch (e) {
        if (!mounted.current || mine !== gen.current) return;
        allInFlight.current = false;
        if (isConnectionError(e)) reportErrorRef.current(e);
        setPhase(loaded.current ? "ready" : "error");
        setRefreshFailed(loaded.current !== null);
      }
    },
    [post],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const key = `${range.from}|${range.to}`;
  const current = useRef({ range, period, key });
  current.current = { range, period, key };

  useEffect(() => {
    const resumed = !wasEnabled.current;
    wasEnabled.current = enabled;
    if (!enabled) return;
    const last = asked.current;
    if (resumed || !last || last.key !== key) {
      asked.current = { key, period };
      void run(range, period, false, !loaded.current || last?.key !== key);
    } else if (last.period !== period) {
      asked.current = { key, period };
      void run(range, period, !allInFlight.current, true);
    }
  }, [enabled, key, period, range, run]);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  return {
    phase,
    report,
    refreshFailed,
    retry: () => {
      const c = current.current;
      void run(c.range, c.period, false, true);
    },
    reload: () => {
      const c = current.current;
      if (enabledRef.current) void run(c.range, c.period, false, false);
    },
  };
}
