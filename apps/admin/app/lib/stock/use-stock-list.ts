"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../data/client";
import type { Fail } from "../data/types";

export interface StockList<T> {
  phase: "loading" | "error" | "ready";
  rows: T[];
  /** Time of the last successful load. */
  lastOk: Date | null;
  /** The last load failed after a first success: the old rows stay. */
  refreshFailed: boolean;
  /** The session ended (401): the old rows stay. */
  sessionEnded: boolean;
  /** Loads again, replacing a first-load error. */
  retry(): void;
  /** Loads again and keeps what is shown meanwhile. */
  reload(): void;
}

/**
 * A report page's list: loads on open and on `reload`, never on a timer (no polling: #165).
 * Only the answer to the newest request counts, so a late older answer is dropped.
 */
export function useStockList<T>(url: string): StockList<T> {
  const [phase, setPhase] = useState<StockList<T>["phase"]>("loading");
  const [rows, setRows] = useState<T[]>([]);
  const [lastOk, setLastOk] = useState<Date | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const gen = useRef(0);
  const loaded = useRef(false);
  const mounted = useRef(true);

  const run = useCallback(async () => {
    const mine = ++gen.current;
    const res = await callApi<{ rows: T[] }>("GET", url);
    if (!mounted.current || mine !== gen.current) return;
    if (!res.ok) {
      failed(res);
      return;
    }
    if (!Array.isArray(res.data?.rows)) {
      failed({ ok: false, kind: "bad_response" });
      return;
    }
    loaded.current = true;
    setRows(res.data.rows);
    setPhase("ready");
    setLastOk(new Date());
    setRefreshFailed(false);
    setSessionEnded(false);

    function failed(f: { ok: false } & Fail) {
      if (f.kind === "unauthorized") setSessionEnded(true);
      // Never keep data after the access was taken away
      if (f.kind === "forbidden") {
        loaded.current = false;
        setRows([]);
      }
      if (loaded.current) setRefreshFailed(true);
      else setPhase("error");
    }
  }, [url]);

  useEffect(() => {
    mounted.current = true;
    void run();
    return () => {
      mounted.current = false;
    };
  }, [run]);

  return {
    phase,
    rows,
    lastOk,
    refreshFailed,
    sessionEnded,
    retry: () => {
      setPhase("loading");
      void run();
    },
    reload: () => void run(),
  };
}
