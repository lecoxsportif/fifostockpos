import { useEffect, useRef, useState } from "react";
import { AdminApiError } from "../api";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

export interface Paged<T> {
  phase: "loading" | "error" | "ready";
  rows: T[];
  hasMore: boolean;
  loadingMore: boolean;
  moreError: boolean;
  retry(): void;
  loadMore(): void;
}

/**
 * Pages of rows for one `resetKey` (a filter, a shift). A new key starts again at the first
 * page, and an answer for an older key never replaces the rows of the current one.
 */
export function usePaged<T>({
  resetKey,
  pageSize,
  fetchPage,
  keyOf,
  reportError,
}: {
  resetKey: string;
  pageSize: number;
  /** One page from `offset`; may throw `AdminApiError`. */
  fetchPage: (offset: number) => Promise<T[]>;
  keyOf?: (row: T) => string | null;
  reportError: (e: unknown) => void;
}): Paged<T> {
  const [phase, setPhase] = useState<Paged<T>["phase"]>("loading");
  const [rows, setRows] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);

  const gen = useRef(0);
  const mounted = useRef(true);
  const rowsRef = useRef<T[]>([]);
  const hasMoreRef = useRef(false);
  const moreRunning = useRef(false);
  const args = useRef({ fetchPage, keyOf, reportError });
  args.current = { fetchPage, keyOf, reportError };

  const merge = (a: T[], b: T[]): T[] => {
    const of = args.current.keyOf;
    if (!of) return [...a, ...b];
    const seen = new Set<string>();
    return [...a, ...b].filter((r) => {
      const k = of(r);
      if (k === null) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  const first = async () => {
    const mine = ++gen.current;
    moreRunning.current = false;
    setLoadingMore(false);
    setMoreError(false);
    try {
      const page = await args.current.fetchPage(0);
      if (!mounted.current || mine !== gen.current) return;
      rowsRef.current = merge([], page);
      setRows(rowsRef.current);
      hasMoreRef.current = page.length === pageSize;
      setHasMore(hasMoreRef.current);
      setPhase("ready");
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) args.current.reportError(e);
      setPhase("error");
    }
  };
  const firstRef = useRef(first);
  firstRef.current = first;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new key restarts the list; the answer for the old key is dropped by `gen`.
  useEffect(() => {
    rowsRef.current = [];
    setRows([]);
    hasMoreRef.current = false;
    setHasMore(false);
    setPhase("loading");
    void firstRef.current();
  }, [resetKey]);

  const loadMore = async () => {
    // A ref, not state: two presses in the same frame send one request.
    if (moreRunning.current || !hasMoreRef.current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(false);
    const mine = gen.current;
    try {
      const page = await args.current.fetchPage(rowsRef.current.length);
      if (!mounted.current || mine !== gen.current) return;
      rowsRef.current = merge(rowsRef.current, page);
      setRows(rowsRef.current);
      hasMoreRef.current = page.length === pageSize;
      setHasMore(hasMoreRef.current);
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      // The list shrank below the offset: nothing more to show.
      if (e instanceof AdminApiError && e.code === "PGRST103") {
        hasMoreRef.current = false;
        setHasMore(false);
      } else {
        if (isConnectionError(e)) args.current.reportError(e);
        setMoreError(true);
      }
    } finally {
      if (mine === gen.current) {
        moreRunning.current = false;
        if (mounted.current) setLoadingMore(false);
      }
    }
  };

  return {
    phase,
    rows,
    hasMore,
    loadingMore,
    moreError,
    retry: () => {
      setPhase("loading");
      void first();
    },
    loadMore: () => void loadMore(),
  };
}
