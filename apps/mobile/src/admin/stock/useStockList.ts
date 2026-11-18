import { useCallback, useEffect, useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { useAdminConnection } from "../connection";
import { useActive } from "../flags/useActive";
import { LIST_PAGE_SIZE } from "./lists";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

export interface StockList<T> {
  phase: "loading" | "error" | "ready";
  rows: T[];
  /** The last refresh failed (after a first success). */
  refreshFailed: boolean;
  retry(): void;
  /** Asks again now; an answer that was asked for earlier is discarded. */
  reload(): void;
}

/**
 * Every row of an unpaged view: asks `limit=1000&offset=n` until a page is short. Loads when
 * the screen is open, focused and online; no timer.
 */
export function useStockList<T extends { id: string }>(
  pathOf: (offset: number) => string,
  parse: (text: string) => T[],
): StockList<T> {
  const { status, reportError } = useAdminConnection();
  const active = useActive();
  const enabled = active && status === "online";

  const [phase, setPhase] = useState<StockList<T>["phase"]>("loading");
  const [rows, setRows] = useState<T[]>([]);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const mounted = useRef(true);
  const loaded = useRef(false);
  /** Bumped by every load: only the newest answer counts. */
  const gen = useRef(0);
  const args = useRef({ pathOf, parse, reportError });
  args.current = { pathOf, parse, reportError };

  const run = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const all: T[] = [];
      const seen = new Set<string>();
      for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
        const res = await getAdminApi().request(
          "GET",
          args.current.pathOf(offset),
        );
        const page = args.current.parse(await res.text());
        if (!mounted.current || mine !== gen.current) return;
        for (const r of page)
          if (!seen.has(r.id)) {
            seen.add(r.id);
            all.push(r);
          }
        if (page.length < LIST_PAGE_SIZE) break;
      }
      loaded.current = true;
      setRows(all);
      setPhase("ready");
      setRefreshFailed(false);
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) args.current.reportError(e);
      if (!loaded.current) setPhase("error");
      else setRefreshFailed(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (enabled) void run();
  }, [enabled, run]);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  return {
    phase,
    rows,
    refreshFailed,
    retry: () => {
      setPhase("loading");
      void run();
    },
    reload: () => {
      if (enabledRef.current) void run();
    },
  };
}
