import { useEffect, useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AUDIT_PAGE_SIZE } from "../constants";
import {
  auditPath,
  dedupe,
  parseAudit,
  type AuditAction,
  type AuditRow,
} from "./model";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

export interface AuditList {
  phase: "loading" | "error" | "ready";
  rows: AuditRow[];
  /** The last page was full, so there may be more. */
  hasMore: boolean;
  loadingMore: boolean;
  moreError: boolean;
  /** The last refresh failed (after a first success); the rows stay. */
  refreshFailed: boolean;
  /** Loads page 1 again after a first-load error. */
  retry(): void;
  /** Pull to refresh: page 1 again, replacing the rows only when it succeeds. */
  reload(): void;
  loadMore(): void;
}

/**
 * The audit list for one action filter. A new filter starts again at page 1 and an answer for
 * an older filter never replaces the rows of the current one. No polling: it loads on mount,
 * on a filter change, on pull to refresh and on `Load more`.
 */
export function useAuditList({
  action,
  reportError,
}: {
  action: AuditAction | null;
  reportError: (e: unknown) => void;
}): AuditList {
  const [phase, setPhase] = useState<AuditList["phase"]>("loading");
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const rowsRef = useRef<AuditRow[]>([]);
  const hasMoreRef = useRef(false);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const moreRunning = useRef(false);
  /** Bumped by every page-1 load and filter change: only the newest answer counts. */
  const gen = useRef(0);
  const args = useRef({ action, reportError });
  args.current = { action, reportError };

  const commit = (next: AuditRow[], more: boolean) => {
    rowsRef.current = next;
    setRows(next);
    hasMoreRef.current = more;
    setHasMore(more);
  };

  const first = async () => {
    const mine = ++gen.current;
    // A new page 1 makes any load-more in flight obsolete.
    moreRunning.current = false;
    setLoadingMore(false);
    setMoreError(false);
    try {
      const res = await getAdminApi().request(
        "GET",
        auditPath(args.current.action, 0),
      );
      const page = parseAudit(await res.text());
      if (!mounted.current || mine !== gen.current) return;
      commit(dedupe(page), page.length === AUDIT_PAGE_SIZE);
      loaded.current = true;
      setPhase("ready");
      setRefreshFailed(false);
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) args.current.reportError(e);
      if (!loaded.current) setPhase("error");
      else setRefreshFailed(true);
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

  // A new filter starts empty: rows of another action never show.
  useEffect(() => {
    loaded.current = false;
    commit([], false);
    setPhase("loading");
    setRefreshFailed(false);
    void firstRef.current();
  }, [action]);

  const loadMore = async () => {
    // A ref, not state: two presses in the same frame send one request.
    if (moreRunning.current || !hasMoreRef.current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(false);
    const mine = gen.current;
    try {
      const res = await getAdminApi().request(
        "GET",
        auditPath(args.current.action, rowsRef.current.length),
      );
      const page = parseAudit(await res.text());
      if (!mounted.current || mine !== gen.current) return;
      commit(
        dedupe([...rowsRef.current, ...page]),
        page.length === AUDIT_PAGE_SIZE,
      );
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      // The log is shorter than the offset: nothing more to show.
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
    refreshFailed,
    retry: () => {
      setPhase("loading");
      void first();
    },
    reload: () => void first(),
    loadMore: () => void loadMore(),
  };
}
