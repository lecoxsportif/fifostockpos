"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../data/client";
import type { Period, Range, Report } from "./model";

/** What is on screen: the report with the range and period it was asked for. */
export interface Shown {
  report: Report;
  range: Range;
  period: Period;
}

export interface ReportState {
  /** `loading`: nothing to show yet (first load, new range, period, retry). */
  phase: "loading" | "error" | "ready";
  shown: Shown | null;
  /** The last load failed after a first success. */
  refreshFailed: boolean;
  sessionEnded: boolean;
  retry(): void;
  /** Asks for all three again. */
  reload(): void;
}

interface Answer {
  totals: Report["totals"] | null;
  chart: Report["chart"];
  items: Report["items"] | null;
}

const url = (r: Range, p: Period, chartOnly: boolean) =>
  `/api/admin/reports?from=${r.from}&to=${r.to}&period=${p}${chartOnly ? "&part=chart" : ""}`;

/**
 * The report requests. One endpoint answers totals, chart and items together or fails whole;
 * a new period asks for the chart only. Only the newest answer counts. No timer.
 */
export function useReport(range: Range, period: Period): ReportState {
  const [phase, setPhase] = useState<ReportState["phase"]>("loading");
  const [shown, setShown] = useState<Shown | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);

  const mounted = useRef(true);
  /** Bumped by every load: only the newest answer counts. */
  const gen = useRef(0);
  const loaded = useRef<Shown | null>(null);
  const allInFlight = useRef(false);
  const asked = useRef<{ key: string; period: Period } | null>(null);

  const run = useCallback(
    async (r: Range, p: Period, chartOnly: boolean, showLoading: boolean) => {
      const mine = ++gen.current;
      const base = loaded.current;
      const onlyChart =
        chartOnly &&
        base !== null &&
        base.range.from === r.from &&
        base.range.to === r.to;
      allInFlight.current = !onlyChart;
      if (showLoading) setPhase("loading");
      const res = await callApi<Answer>("GET", url(r, p, onlyChart));
      if (!mounted.current || mine !== gen.current) return;
      allInFlight.current = false;
      const a = res.ok ? res.data : null;
      const usable =
        a !== null &&
        Array.isArray(a.chart) &&
        (onlyChart || (a.totals !== null && Array.isArray(a.items)));
      if (!res.ok || !usable) {
        if (!res.ok && res.kind === "unauthorized") setSessionEnded(true);
        if (!res.ok && res.kind === "forbidden") loaded.current = null;
        setShown(loaded.current);
        setPhase(loaded.current ? "ready" : "error");
        setRefreshFailed(loaded.current !== null);
        return;
      }
      const next: Shown =
        onlyChart && base
          ? {
              report: { ...base.report, chart: a.chart },
              range: base.range,
              period: p,
            }
          : {
              report: {
                totals: a.totals as Report["totals"],
                chart: a.chart,
                items: a.items as Report["items"],
              },
              range: r,
              period: p,
            };
      loaded.current = next;
      setShown(next);
      setPhase("ready");
      setRefreshFailed(false);
      setSessionEnded(false);
    },
    [],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const key = `${range.from}|${range.to}`;
  const current = useRef({ range, period });
  current.current = { range, period };

  useEffect(() => {
    const last = asked.current;
    if (!last || last.key !== key) {
      asked.current = { key, period };
      void run(range, period, false, true);
    } else if (last.period !== period) {
      asked.current = { key, period };
      void run(range, period, !allInFlight.current, true);
    }
  }, [key, period, range, run]);

  return {
    phase,
    shown,
    refreshFailed,
    sessionEnded,
    retry: () => {
      const c = current.current;
      void run(c.range, c.period, false, true);
    },
    reload: () => {
      const c = current.current;
      void run(c.range, c.period, false, false);
    },
  };
}
