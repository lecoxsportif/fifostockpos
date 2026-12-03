import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { APPROVALS_POLL_MS, PUSH_SAFETY_POLL_MS } from "../constants";
import { usePushSignals, type PushSource } from "../realtime/push";
import { loadQueue, type QueueRow } from "./queue";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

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
 * The queue and its polling. Polls `APPROVALS_POLL_MS` after the previous refresh finished,
 * only while the screen has focus, the app is in the foreground and the connection is online.
 * With a `push` source, a signal refreshes at once (never two at a time: one more runs after the
 * current one) and, while the source is connected, the poll slows to `PUSH_SAFETY_POLL_MS`.
 * `onVanished` gets the rows that a refresh removed without this screen actioning them.
 */
export function useApprovalsQueue({
  online,
  reportError,
  onVanished,
  push,
}: {
  push?: PushSource | null;
  online: boolean;
  reportError: (e: unknown) => void;
  onVanished: (rows: QueueRow[]) => void;
}): ApprovalsQueue {
  const [phase, setPhase] = useState<ApprovalsQueue["phase"]>("loading");
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [lastOk, setLastOk] = useState<Date | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(
    // "unknown" before the first change event on some platforms: not a background.
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive",
  );

  const rowsRef = useRef<QueueRow[]>([]);
  const inFlight = useRef(new Set<string>());
  const actioned = useRef(new Set<string>());
  const running = useRef(false);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef<() => void>(() => {});
  /** A signal arrived while a refresh was running: one more follows it. */
  const dirty = useRef(false);
  const pushConnected = useRef(false);
  const active = focused && foreground && online;
  const activeRef = useRef(active);
  activeRef.current = active;
  const callbacks = useRef({ reportError, onVanished });
  callbacks.current = { reportError, onVanished };

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener("change", (s) =>
      setForeground(s === "active"),
    );
    return () => {
      mounted.current = false;
      sub?.remove();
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
      const result = await loadQueue(getAdminApi());
      if (!mounted.current) return;
      const prev = rowsRef.current;
      let next = result.rows.filter((r) => !actioned.current.has(r.id));
      const hidden = result.rows.length - next.length;
      // A row whose call is in flight stays, even if the server no longer lists it.
      const kept = prev.filter(
        (r) => inFlight.current.has(r.id) && !next.some((n) => n.id === r.id),
      );
      if (kept.length > 0) next = [...next, ...kept].sort(byAge);
      const vanished = prev.filter((r) => !next.some((n) => n.id === r.id));
      commit(next);
      setTotal(Math.max(0, result.total - hidden));
      loaded.current = true;
      setPhase("ready");
      setLastOk(new Date());
      setRefreshFailed(false);
      if (vanished.length > 0) callbacks.current.onVanished(vanished);
    } catch (e) {
      if (!mounted.current) return;
      if (isConnectionError(e)) callbacks.current.reportError(e);
      else if (!loaded.current) setPhase("error");
      else setRefreshFailed(true);
    } finally {
      running.current = false;
      if (mounted.current && activeRef.current) {
        if (dirty.current) {
          dirty.current = false;
          void runRef.current();
        } else {
          timer.current = setTimeout(
            () => runRef.current(),
            pushConnected.current ? PUSH_SAFETY_POLL_MS : APPROVALS_POLL_MS,
          );
        }
      } else dirty.current = false;
    }
  }, []);
  runRef.current = run;

  // Runs at once whenever polling becomes allowed (mount, focus, foreground, back online).
  useEffect(() => {
    if (!active) return;
    void runRef.current();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [active]);

  usePushSignals(push, active, pushConnected, {
    onSignal: () => {
      if (!activeRef.current) return;
      if (running.current) dirty.current = true;
      else void runRef.current();
    },
    // Events may have been missed while it was down, and the poll interval changes with it.
    onConnectionChange: () => {
      if (!activeRef.current) return;
      if (running.current) dirty.current = true;
      else void runRef.current();
    },
  });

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
