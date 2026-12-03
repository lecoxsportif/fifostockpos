import { useCallback, useEffect, useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import {
  FLAGS_PAGE_SIZE,
  FLAGS_POLL_MS,
  PUSH_SAFETY_POLL_MS,
} from "../constants";
import { usePushSignals, type PushSource } from "../realtime/push";
import {
  dedupe,
  flagsPath,
  parseFlags,
  type FlagRow,
  type FlagStatus,
  type FlagType,
} from "./model";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

export interface FlagList {
  phase: "loading" | "error" | "ready";
  rows: FlagRow[];
  /** The server returned a full page, so there may be more. */
  hasMore: boolean;
  loadingMore: boolean;
  moreError: boolean;
  /** The last refresh failed (after a first success). */
  refreshFailed: boolean;
  /** Loads the first page again, replacing a first-load error. */
  retry(): void;
  /** Refreshes now, and discards an answer that was asked for earlier. */
  reload(): void;
  loadMore(): void;
  /** Removes a row that was just resolved (the reload confirms it). */
  drop(id: string): void;
}

/**
 * One view of the flags inbox (a status, an optional type). While `enabled` it loads at once
 * and, when `poll` is set, again `FLAGS_POLL_MS` after each load finished. A refresh asks for as
 * many whole pages as are on screen, so a row on page two that is resolved elsewhere goes too.
 * With a `push` source (used only when `poll` is set) a signal refreshes at once, one at a time,
 * and while the source is connected the poll slows to `PUSH_SAFETY_POLL_MS`.
 */
export function useFlagList({
  status,
  type,
  enabled,
  poll,
  reportError,
  push,
}: {
  status: FlagStatus;
  type: FlagType | null;
  enabled: boolean;
  poll: boolean;
  reportError: (e: unknown) => void;
  push?: PushSource | null;
}): FlagList {
  const [phase, setPhase] = useState<FlagList["phase"]>("loading");
  const [rows, setRows] = useState<FlagRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const rowsRef = useRef<FlagRow[]>([]);
  const hasMoreRef = useRef(false);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const running = useRef(false);
  const moreRunning = useRef(false);
  /** Bumped by every refresh: only the newest answer counts. */
  const refreshGen = useRef(0);
  /** Bumped when the view (status or type) changes. */
  const viewGen = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef<(force: boolean) => void>(() => {});
  /** A signal arrived while a refresh was running: one more follows it. */
  const dirty = useRef(false);
  const pushConnected = useRef(false);
  const args = useRef({ status, type, poll, reportError });
  args.current = { status, type, poll, reportError };
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const commit = (next: FlagRow[]) => {
    rowsRef.current = next;
    setRows(next);
  };
  const setMore = (v: boolean) => {
    hasMoreRef.current = v;
    setHasMore(v);
  };

  const run = useCallback(async (force: boolean) => {
    if (!mounted.current) return;
    if (!force && running.current) return;
    const mine = ++refreshGen.current;
    const view = viewGen.current;
    running.current = true;
    clearTimer();
    const { status: s, type: t } = args.current;
    const limit =
      Math.max(1, Math.ceil(rowsRef.current.length / FLAGS_PAGE_SIZE)) *
      FLAGS_PAGE_SIZE;
    try {
      const res = await getAdminApi().request("GET", flagsPath(s, t, limit, 0));
      const next = parseFlags(await res.text());
      if (!mounted.current || mine !== refreshGen.current) return;
      if (view !== viewGen.current) return;
      commit(dedupe(next));
      setMore(next.length === limit);
      loaded.current = true;
      setPhase("ready");
      setRefreshFailed(false);
      setMoreError(false);
    } catch (e) {
      if (!mounted.current || mine !== refreshGen.current) return;
      if (view !== viewGen.current) return;
      if (isConnectionError(e)) args.current.reportError(e);
      if (!loaded.current) setPhase("error");
      else setRefreshFailed(true);
    } finally {
      if (mounted.current && mine === refreshGen.current) {
        running.current = false;
        if (dirty.current && enabledRef.current && args.current.poll) {
          dirty.current = false;
          runRef.current(false);
        } else if (enabledRef.current && args.current.poll) {
          dirty.current = false;
          timer.current = setTimeout(
            () => runRef.current(false),
            pushConnected.current ? PUSH_SAFETY_POLL_MS : FLAGS_POLL_MS,
          );
        } else dirty.current = false;
      }
    }
  }, []);
  runRef.current = (force) => void run(force);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
    };
  }, []);

  // A new view starts empty: rows of another status or type never show.
  useEffect(() => {
    viewGen.current++;
    refreshGen.current++;
    running.current = false;
    moreRunning.current = false;
    loaded.current = false;
    commit([]);
    setMore(false);
    setPhase("loading");
    setRefreshFailed(false);
    setMoreError(false);
    setLoadingMore(false);
  }, [status, type]);

  // Loads at once whenever the view may be read (open, focus, foreground, back online).
  useEffect(() => {
    if (!enabled) return;
    runRef.current(true);
    return clearTimer;
  }, [enabled, status, type]);

  const refreshFromPush = () => {
    if (!enabledRef.current || !args.current.poll) return;
    if (running.current) dirty.current = true;
    else runRef.current(false);
  };
  // Events may have been missed while it was down, and the poll interval changes with it.
  usePushSignals(poll ? push : null, enabled, pushConnected, {
    onSignal: refreshFromPush,
    onConnectionChange: refreshFromPush,
  });

  const loadMore = async () => {
    // A ref, not state: two presses in the same frame send one request.
    if (moreRunning.current || !hasMoreRef.current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(false);
    const view = viewGen.current;
    try {
      const res = await getAdminApi().request(
        "GET",
        flagsPath(
          args.current.status,
          args.current.type,
          FLAGS_PAGE_SIZE,
          rowsRef.current.length,
        ),
      );
      const page = parseFlags(await res.text());
      if (!mounted.current || view !== viewGen.current) return;
      commit(dedupe([...rowsRef.current, ...page]));
      setMore(page.length === FLAGS_PAGE_SIZE);
    } catch (e) {
      if (!mounted.current || view !== viewGen.current) return;
      // The list shrank below the offset: nothing more to show.
      if (e instanceof AdminApiError && e.code === "PGRST103") setMore(false);
      else {
        if (isConnectionError(e)) args.current.reportError(e);
        setMoreError(true);
      }
    } finally {
      moreRunning.current = false;
      if (mounted.current) setLoadingMore(false);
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
      runRef.current(true);
    },
    reload: () => {
      if (enabledRef.current) runRef.current(true);
    },
    loadMore: () => void loadMore(),
    drop: (id) => {
      if (rowsRef.current.some((r) => r.id === id))
        commit(rowsRef.current.filter((r) => r.id !== id));
    },
  };
}
