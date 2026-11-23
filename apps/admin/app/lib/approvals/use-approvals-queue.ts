"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { APPROVALS_POLL_MS } from "../constants";
import { callApi } from "../data/client";
import type { Fail } from "../data/types";
import { useTabVisible } from "../use-tab-visible";
import type { Queue, QueueRow } from "./queue";

const byAge = (a: QueueRow, b: QueueRow) =>
  a.createdAt < b.createdAt
    ? -1
    : a.createdAt > b.createdAt
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;

export interface ApprovalsQueue {
  phase: "loading" | "error" | "ready";
  rows: QueueRow[];
  total: number;
  /** Time of the last successful refresh. */
  lastOk: Date | null;
  /** The last refresh failed (after a first success). */
  refreshFailed: boolean;
  /** Loads again after a failed first load. */
  retry(): void;
  /** Takes the in-flight slot of `id`; false when a call is already running. */
  begin(id: string): boolean;
  end(id: string): void;
  /** `id` was actioned (or is gone): drop the row and never show it again. */
  drop(id: string): void;
}

/**
 * The queue and its polling. Polls `APPROVALS_POLL_MS` after the previous refresh finished
 * (never overlapping), only while the browser tab is visible, and at once when it becomes
 * visible again. `onVanished` gets the rows that a refresh removed without this page actioning them.
 */
export function useApprovalsQueue({
  paused,
  onFail,
  onVanished,
}: {
  /** The session ended: no more requests */
  paused: boolean;
  onFail: (f: Fail) => void;
  onVanished: (rows: QueueRow[]) => void;
}): ApprovalsQueue {
  const [phase, setPhase] = useState<ApprovalsQueue["phase"]>("loading");
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [lastOk, setLastOk] = useState<Date | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const visible = useTabVisible();

  const rowsRef = useRef<QueueRow[]>([]);
  const inFlight = useRef(new Set<string>());
  const actioned = useRef(new Set<string>());
  const running = useRef(false);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef<() => void>(() => {});
  const active = visible && !paused;
  const activeRef = useRef(active);
  activeRef.current = active;
  const callbacks = useRef({ onFail, onVanished });
  callbacks.current = { onFail, onVanished };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  const commit = (next: QueueRow[]) => {
    rowsRef.current = next;
    setRows(next);
  };

  const run = useCallback(async () => {
    if (running.current || !mounted.current) return;
    running.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    try {
      const result = await callApi<Queue>("GET", "/api/admin/approvals");
      if (!mounted.current) return;
      if (!result.ok) {
        callbacks.current.onFail(result);
        if (!loaded.current) setPhase("error");
        else setRefreshFailed(true);
        return;
      }
      const prev = rowsRef.current;
      let next = result.data.rows.filter((r) => !actioned.current.has(r.id));
      const hidden = result.data.rows.length - next.length;
      // A row whose call is in flight stays, even if the server no longer lists it.
      const kept = prev.filter(
        (r) => inFlight.current.has(r.id) && !next.some((n) => n.id === r.id),
      );
      if (kept.length > 0) next = [...next, ...kept].sort(byAge);
      const vanished = prev.filter((r) => !next.some((n) => n.id === r.id));
      commit(next);
      setTotal(Math.max(0, result.data.total - hidden));
      loaded.current = true;
      setPhase("ready");
      setLastOk(new Date());
      setRefreshFailed(false);
      if (vanished.length > 0) callbacks.current.onVanished(vanished);
    } finally {
      running.current = false;
      if (mounted.current && activeRef.current)
        timer.current = setTimeout(() => {
          if (activeRef.current) runRef.current();
        }, APPROVALS_POLL_MS);
    }
  }, []);
  runRef.current = run;

  // Runs at once whenever polling becomes allowed (mount, tab visible again)
  useEffect(() => {
    if (!active) return;
    void runRef.current();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [active]);

  return {
    phase,
    rows,
    total,
    lastOk,
    refreshFailed,
    retry: () => {
      setPhase("loading");
      void runRef.current();
    },
    begin: (id) => {
      if (inFlight.current.has(id)) return false;
      inFlight.current.add(id);
      return true;
    },
    end: (id) => {
      inFlight.current.delete(id);
    },
    drop: (id) => {
      actioned.current.add(id);
      if (rowsRef.current.some((r) => r.id === id)) {
        commit(rowsRef.current.filter((r) => r.id !== id));
        setTotal((t) => Math.max(0, t - 1));
      }
    },
  };
}
