import { useEffect, useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { useAdminConnection } from "../connection";
import {
  parseRecalculated,
  RECALCULATE_PATH,
  type Recalculated,
} from "./model";

export type RecalcOutcome = "changed" | "unchanged" | "failed" | null;

export interface Recalculator {
  busy: boolean;
  /** The one message on screen; null before the first press and after leaving the shift. */
  outcome: RecalcOutcome;
  run(): void;
}

/**
 * Recalculates one closed shift. `onChanged` hears about new totals (merge them, reload the
 * lists). An answer for a shift the Admin has left is dropped.
 */
export function useRecalculate({
  shiftId,
  onChanged,
}: {
  shiftId: string;
  onChanged: (totals: Recalculated) => void;
}): Recalculator {
  const { reportError, refresh } = useAdminConnection();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RecalcOutcome>(null);
  const gen = useRef(0);
  // A ref, not state: two presses in the same frame send one request.
  const inflight = useRef(false);
  const live = useRef({ reportError, refresh, onChanged });
  live.current = { reportError, refresh, onChanged };

  // Another shift, or leaving: forget the message and drop any answer still on its way.
  useEffect(() => {
    setBusy(false);
    setOutcome(null);
    inflight.current = false;
    return () => {
      gen.current++;
    };
  }, [shiftId]);

  async function run() {
    if (inflight.current) return;
    inflight.current = true;
    const mine = ++gen.current;
    setBusy(true);
    setOutcome(null);
    try {
      const res = await getAdminApi().request("POST", RECALCULATE_PATH, {
        body: { shift_id: shiftId },
      });
      const totals = parseRecalculated(await res.text());
      if (mine !== gen.current) return;
      if (totals.changed) {
        live.current.onChanged(totals);
        live.current.refresh();
      }
      setOutcome(totals.changed ? "changed" : "unchanged");
    } catch (e) {
      if (mine !== gen.current) return;
      if (
        e instanceof AdminApiError &&
        (e.kind === "offline" || e.kind === "timeout")
      )
        live.current.reportError(e);
      setOutcome("failed");
    } finally {
      if (mine === gen.current) {
        inflight.current = false;
        setBusy(false);
      }
    }
  }

  return { busy, outcome, run: () => void run() };
}
