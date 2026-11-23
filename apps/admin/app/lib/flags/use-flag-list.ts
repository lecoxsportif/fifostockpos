"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FLAGS_PAGE_SIZE, FLAGS_POLL_MS } from "../constants";
import { callApi } from "../data/client";
import type { Fail } from "../data/types";
import { dedupe, type FlagRow, type FlagStatus, type FlagType } from "./model";

export interface FlagList {
  phase: "loading" | "error" | "ready";
  rows: FlagRow[];
  /** The server returned a full page, so there may be more. */
  hasMore: boolean;
  loadingMore: boolean;
  moreError: boolean;
  /** Time of the last successful refresh. */
  lastOk: Date | null;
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

const query = (
  status: FlagStatus,
  type: FlagType | null,
  limit: number,
  offset: number,
) =>
  `/api/admin/flags?status=${status}${type === null ? "" : `&type=${type}`}` +
  `&limit=${limit}&offset=${offset}`;

/**
 * One view of the flags list (a status, an optional type). While `enabled` it loads at once
 * and again `FLAGS_POLL_MS` after each load finished, never overlapping. A refresh asks for as
 * many whole pages as are on screen, so a row on page two that is resolved elsewhere goes too.
 */
export function useFlagList({
  status,
  type,
  enabled,
  onFail,
}: {
  status: FlagStatus;
  type: FlagType | null;
  enabled: boolean;
  onFail: (f: Fail) => void;
}): FlagList {
  const [phase, setPhase] = useState<FlagList["phase"]>("loading");
  const [rows, setRows] = useState<FlagRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [lastOk, setLastOk] = useState<Date | null>(null);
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
  const args = useRef({ status, type, onFail });
  args.current = { status, type, onFail };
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
      const res = await callApi<{ rows: FlagRow[] }>(
        "GET",
        query(s, t, limit, 0),
      );
      if (!mounted.current || mine !== refreshGen.current) return;
      if (view !== viewGen.current) return;
      if (!res.ok) {
        args.current.onFail(res);
        if (!loaded.current) setPhase("error");
        else setRefreshFailed(true);
        return;
      }
      commit(dedupe(res.data.rows));
      setMore(res.data.rows.length === limit);
      loaded.current = true;
      setPhase("ready");
      setLastOk(new Date());
      setRefreshFailed(false);
      setMoreError(false);
    } finally {
      if (mounted.current && mine === refreshGen.current) {
        running.current = false;
        if (enabledRef.current)
          timer.current = setTimeout(() => {
            if (enabledRef.current) runRef.current(false);
          }, FLAGS_POLL_MS);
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
    setLastOk(null);
    setRefreshFailed(false);
    setMoreError(false);
    setLoadingMore(false);
  }, [status, type]);

  // Loads at once whenever the view may be read (open, tab visible again)
  useEffect(() => {
    if (!enabled) return;
    runRef.current(true);
    return clearTimer;
  }, [enabled, status, type]);

  const loadMore = async () => {
    // A ref, not state: two clicks in the same frame send one request.
    if (moreRunning.current || !hasMoreRef.current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(false);
    const view = viewGen.current;
    try {
      const res = await callApi<{ rows: FlagRow[] }>(
        "GET",
        query(
          args.current.status,
          args.current.type,
          FLAGS_PAGE_SIZE,
          rowsRef.current.length,
        ),
      );
      if (!mounted.current || view !== viewGen.current) return;
      if (!res.ok) {
        args.current.onFail(res);
        setMoreError(true);
        return;
      }
      commit(dedupe([...rowsRef.current, ...res.data.rows]));
      setMore(res.data.rows.length === FLAGS_PAGE_SIZE);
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
    lastOk,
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
