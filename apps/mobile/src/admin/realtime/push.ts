import { useEffect, useRef } from "react";

/**
 * A push source tells a screen that something may have changed. It never carries data: the
 * screen answers a signal by running its normal REST refresh, and what is listed comes only from
 * that request.
 */
export interface PushSource {
  /**
   * Starts listening. `onSignal` is called for every change signal. `onConnected` is called with
   * `true` when the socket is up and with `false` when it goes down. Returns the unsubscribe,
   * which closes whatever the source opened once nobody listens.
   */
  subscribe(
    onSignal: () => void,
    onConnected?: (connected: boolean) => void,
  ): () => void;
}

/**
 * Listens to `push` only while `active` (focused, foreground, online). `onSignal` runs for a
 * signal; `onConnectionChange` runs when the connected state changes (never for the first
 * `false`). `connected` is a ref the caller owns: true while the source reports connected. A source that throws
 * is ignored: the screen stays on its poll, with no error shown or reported.
 */
export function usePushSignals(
  push: PushSource | null | undefined,
  active: boolean,
  connected: { current: boolean },
  handlers: { onSignal(): void; onConnectionChange(): void },
): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    connected.current = false;
    if (!push || !active) return;
    let live = true;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = push.subscribe(
        () => {
          if (live) latest.current.onSignal();
        },
        (c) => {
          if (!live || c === connected.current) return;
          connected.current = c;
          latest.current.onConnectionChange();
        },
      );
    } catch {
      // A broken push source leaves the poll in charge.
    }
    return () => {
      live = false;
      connected.current = false;
      try {
        unsubscribe?.();
      } catch {
        // nothing to do
      }
    };
  }, [push, active, connected]);
}
