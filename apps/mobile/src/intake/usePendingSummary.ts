import { useEffect, useState } from "react";
import { useDataLayer } from "../auth/provider";

export interface PendingSummary {
  /** Queued rows; null while loading, without a data layer, or on error. */
  pending: number | null;
  /** `failed_uploads` rows; null while loading, without a data layer, or on error. */
  failed: number | null;
}

/** Live local counts for the Intake home. Reads local data only. */
export function usePendingSummary(): PendingSummary {
  const layer = useDataLayer();
  const [pending, setPending] = useState<number | null>(null);
  const [failed, setFailed] = useState<number | null>(null);

  useEffect(() => {
    setPending(null);
    setFailed(null);
    if (!layer) return;
    let alive = true;
    const unsubs: (() => void)[] = [];
    try {
      unsubs.push(
        layer.watchPendingCount((n) => {
          if (alive) setPending(n);
        }),
      );
    } catch {
      if (alive) setPending(null);
    }
    try {
      unsubs.push(
        layer.failedUploads.watch((rows) => {
          if (alive) setFailed(rows.length);
        }),
      );
    } catch {
      if (alive) setFailed(null);
    }
    return () => {
      alive = false;
      for (const u of unsubs) u();
    };
  }, [layer]);

  return { pending, failed };
}
