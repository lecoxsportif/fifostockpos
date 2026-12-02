import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { registerSignOutBlocker } from "../auth";
import { useDataLayer } from "../auth/provider";
import type { Shift } from "../db/data-layer";

export const SIGN_OUT_BLOCKED = "Close your shift before you sign out.";

export type OpenShiftState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "open"; shift: Shift }
  | { status: "unavailable" };

/** What the gate shows after a close; never stored. */
export interface ShiftNotice {
  /** The phone was offline when the shift was closed. */
  offline: boolean;
  /** The shift that was closed, for the count of sales the server did not accept. */
  shiftId: string;
}

interface ShiftContextValue {
  state: OpenShiftState;
  notice: ShiftNotice | null;
  setNotice: (notice: ShiftNotice | null) => void;
}

const ShiftContext = createContext<ShiftContextValue | null>(null);

const LOADING: OpenShiftState = { status: "loading" };
const NONE: OpenShiftState = { status: "none" };
const UNAVAILABLE: OpenShiftState = { status: "unavailable" };

/**
 * The open shift, live from the local `shifts` table (`layer.shifts.watchCurrent`),
 * and the sign-out block that goes with it.
 */
export function ShiftProvider({ children }: { children: ReactNode }) {
  const layer = useDataLayer();
  const [watched, setWatched] = useState<OpenShiftState>(LOADING);
  const [notice, setNotice] = useState<ShiftNotice | null>(null);

  useEffect(() => {
    setNotice(null);
    if (!layer) return;
    setWatched(LOADING);
    let stop: (() => void) | undefined;
    try {
      stop = layer.shifts.watchCurrent(
        (shift) => setWatched(shift ? { status: "open", shift } : NONE),
        () => setWatched(UNAVAILABLE),
      );
    } catch {
      setWatched(UNAVAILABLE);
    }
    return () => stop?.();
  }, [layer]);

  useEffect(() => {
    if (!layer) return;
    // Reads the local database when sign-out is pressed, never a copy in state.
    return registerSignOutBlocker(async () =>
      (await layer.shifts.current()) ? SIGN_OUT_BLOCKED : null,
    );
  }, [layer]);

  const state = layer ? watched : UNAVAILABLE;
  const value = useMemo(() => ({ state, notice, setNotice }), [state, notice]);
  return (
    <ShiftContext.Provider value={value}>{children}</ShiftContext.Provider>
  );
}

function useShiftContext(): ShiftContextValue {
  const value = useContext(ShiftContext);
  if (!value) throw new Error("useOpenShift must be used inside ShiftProvider");
  return value;
}

/** The seam for the sale (#32) and refund (#33) screens. Live; no manual refresh. */
export function useOpenShift(): OpenShiftState {
  return useShiftContext().state;
}

/** The `Shift closed` notice of the gate, and how to set or clear it. */
export function useShiftNotice(): {
  notice: ShiftNotice | null;
  setNotice: (notice: ShiftNotice | null) => void;
} {
  const { notice, setNotice } = useShiftContext();
  return { notice, setNotice };
}
