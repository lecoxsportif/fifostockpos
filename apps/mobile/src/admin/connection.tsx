import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { reactNativeAppState, type AppStateSource } from "../auth/provider";
import { getAdminApi } from "../runtime";
import { AdminApiError } from "./api";
import { ADMIN_CHECK_INTERVAL_MS, ADMIN_RETRY_MS } from "./constants";

export interface AdminConnection {
  status: "online" | "offline";
  /** null: no answer for this count (never a stale number). */
  pendingCount: number | null;
  openFlagCount: number | null;
  /** True while a refresh is in flight. */
  refreshing: boolean;
  /** Runs one refresh unless one is already running. */
  refresh(): void;
  /** A screen reports a failed request: offline and timeout mean offline at once. */
  reportError(error: unknown): void;
}

const noop = () => {};
const DEFAULT: AdminConnection = {
  status: "online",
  pendingCount: null,
  openFlagCount: null,
  refreshing: false,
  refresh: noop,
  reportError: noop,
};

const Context = createContext<AdminConnection>(DEFAULT);

export function useAdminConnection(): AdminConnection {
  return useContext(Context);
}

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

/**
 * Badge counts and the connection state of the Admin area. The two badge requests are also
 * the connectivity probe: offline means both failed with offline or timeout.
 */
export function AdminProvider({
  appState = reactNativeAppState,
  children,
}: {
  appState?: AppStateSource;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<"online" | "offline">("online");
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [openFlagCount, setOpenFlagCount] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const alive = useRef(true);
  const inflight = useRef(false);
  const statusRef = useRef<"online" | "offline">("online");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef<() => void>(noop);

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(
      () => runRef.current(),
      statusRef.current === "offline"
        ? ADMIN_RETRY_MS
        : ADMIN_CHECK_INTERVAL_MS,
    );
  }, []);

  const run = useCallback(() => {
    if (inflight.current || !alive.current) return;
    inflight.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setRefreshing(true);
    const ask = (table: string, filter: string) =>
      Promise.resolve().then(() => getAdminApi().count(table, filter));
    void Promise.allSettled([
      ask("purchase_submissions", "status=eq.pending"),
      ask("flags", "status=eq.open"),
    ]).then(([pending, flags]) => {
      inflight.current = false;
      if (!alive.current) return;
      setPendingCount(pending.status === "fulfilled" ? pending.value : null);
      setOpenFlagCount(flags.status === "fulfilled" ? flags.value : null);
      const next =
        pending.status === "rejected" &&
        flags.status === "rejected" &&
        isConnectionError(pending.reason) &&
        isConnectionError(flags.reason)
          ? "offline"
          : "online";
      statusRef.current = next;
      setStatus(next);
      setRefreshing(false);
      schedule();
    });
  }, [schedule]);
  runRef.current = run;

  useEffect(() => {
    alive.current = true;
    run();
    const unsubscribe = appState.subscribe(() => runRef.current());
    return () => {
      alive.current = false;
      unsubscribe();
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [appState, run]);

  const refresh = useCallback(() => runRef.current(), []);

  const reportError = useCallback(
    (error: unknown) => {
      if (!isConnectionError(error) || !alive.current) return;
      statusRef.current = "offline";
      setStatus("offline");
      if (!inflight.current) schedule();
    },
    [schedule],
  );

  const value = useMemo<AdminConnection>(
    () => ({
      status,
      pendingCount,
      openFlagCount,
      refreshing,
      refresh,
      reportError,
    }),
    [status, pendingCount, openFlagCount, refreshing, refresh, reportError],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
