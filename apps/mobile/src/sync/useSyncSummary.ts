import { useEffect, useState } from "react";
import type { FailedUploadRow, SyncStatusInfo } from "../db";
import { reactNativeAppState, type AppStateSource } from "../auth/provider";
import type { DataLayerPort } from "../auth/types";
import { SYNC_TICK_MS } from "./constants";
import { isStale, oldestMs } from "./format";

export interface SyncSummary {
  /** null while unknown. */
  status: SyncStatusInfo | null;
  /** True when the status cannot be read at all. */
  statusUnavailable: boolean;
  /** Queued rows; null while loading or when the watch threw. */
  pending: number | null;
  /** Failed rows; null while loading or when the watch threw. */
  failedRows: FailedUploadRow[] | null;
  /** Epoch ms of the oldest queued write; null when none or unknown. */
  oldest: number | null;
  /** The clock of the last recompute (ticks every SYNC_TICK_MS). */
  now: number;
  stale: boolean;
}

/**
 * Live local sync facts for the header and the details. Reads local data only and
 * unsubscribes everything on unmount. Never throws.
 */
export function useSyncSummary(
  layer: DataLayerPort | null,
  appState: AppStateSource = reactNativeAppState,
): SyncSummary {
  const [status, setStatus] = useState<SyncStatusInfo | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [failedRows, setFailedRows] = useState<FailedUploadRow[] | null>(null);
  const [oldest, setOldest] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setStatus(null);
    setStatusFailed(false);
    setPending(null);
    setFailedRows(null);
    setOldest(null);
    setNow(Date.now());
    if (!layer) return;
    let alive = true;
    const unsubs: (() => void)[] = [];
    const tick = () => {
      if (alive) setNow(Date.now());
    };

    try {
      setStatus(layer.status());
    } catch {
      setStatusFailed(true); // a delivery from the watch below clears this
    }
    try {
      unsubs.push(
        layer.watchStatus((s) => {
          if (!alive) return;
          setStatusFailed(false);
          setStatus(s);
          tick();
        }),
      );
    } catch {
      // keep the status read above
    }
    try {
      unsubs.push(
        layer.watchPendingCount((n) => {
          if (!alive) return;
          setPending(n);
          tick();
        }),
      );
    } catch {
      setPending(null);
    }
    try {
      unsubs.push(
        layer.failedUploads.watch((rows) => {
          if (!alive) return;
          setFailedRows(rows);
          tick();
        }),
      );
    } catch {
      setFailedRows(null);
    }
    try {
      unsubs.push(
        layer.watchOldestQueuedAt((at) => {
          if (!alive) return;
          setOldest(oldestMs(at));
          tick();
        }),
      );
    } catch {
      setOldest(null);
    }

    const timer = setInterval(tick, SYNC_TICK_MS);
    let stopForeground: (() => void) | null = null;
    try {
      stopForeground = appState.subscribe(tick);
    } catch {
      stopForeground = null;
    }
    return () => {
      alive = false;
      clearInterval(timer);
      stopForeground?.();
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // nothing to do
        }
      }
    };
  }, [layer, appState]);

  return {
    status,
    statusUnavailable: statusFailed && status === null,
    pending,
    failedRows,
    oldest,
    now,
    stale: isStale(pending, oldest, now),
  };
}
