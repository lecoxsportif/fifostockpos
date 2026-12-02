import type { DataLayerPort } from "../auth/types";
import type { AppStateSource } from "../auth/provider";
import { SYNC_STALE_AFTER_HOURS } from "../sync/constants";
import { oldestMs } from "../sync/format";
import {
  STALE_GRACE_MS,
  STALE_MIN_DELAY_MS,
  STALE_NOTIFICATION_ID,
  SYNC_ROUTE,
} from "./constants";
import type { PushDevice } from "./device";

export const STALE_TITLE = "Waiting too long to upload";
export const STALE_BODY = `Something saved on this phone has waited more than ${SYNC_STALE_AFTER_HOURS} hours to upload. Open the app and connect to the internet.`;

const HOUR_MS = 3600000;

/**
 * When the reminder is due: the later of (oldest + the stale limit + 1 s) and 60 s from now. The
 * rule is the one of the in-app warning (`isStale`, strictly more than the limit), never earlier.
 */
export function staleDueAt(oldest: number, now: number): number {
  return Math.max(
    oldest + SYNC_STALE_AFTER_HOURS * HOUR_MS + STALE_GRACE_MS,
    now + STALE_MIN_DELAY_MS,
  );
}

export interface StaleScheduler {
  /** Cancels the notification and stops every watch. Never throws. */
  stop(): void;
}

const channelsMade = new WeakSet<PushDevice>();

/**
 * Keeps one local "sync-stale" notification in step with the queue of a Cashier or Buyer (#163):
 * scheduled while something is queued, cancelled when the queue is empty or on stop. Reads the
 * same watches as useSyncSummary. Every failure is swallowed: the in-app warning still works.
 */
export function startStaleScheduler(opts: {
  device: PushDevice;
  layer: DataLayerPort;
  appState: AppStateSource;
  now?: () => number;
}): StaleScheduler {
  const { device, layer, appState } = opts;
  // No local notifications on this device (no native module): nothing to keep, nothing to watch.
  if (!device.scheduleLocal) return { stop() {} };
  const now = opts.now ?? Date.now;
  let stopped = false;
  let pending: number | null | undefined; // undefined: not heard yet
  let oldest: number | null | undefined;
  let asked = false;
  let dirty = false;
  let running = false;

  const safe = async (f: () => Promise<unknown> | undefined) => {
    try {
      await f();
    } catch {
      // a broken notification system must never break the app
    }
  };

  async function apply(): Promise<void> {
    if (pending === undefined || oldest === undefined) return;
    if (pending === null || pending <= 0 || oldest === null) {
      await safe(() => device.cancelLocal?.(STALE_NOTIFICATION_ID));
      return;
    }
    const at = new Date(staleDueAt(oldest, now()));
    try {
      if (!device.scheduleLocal || !device.getPermission) return;
      let permission = await device.getPermission();
      if (permission === "undetermined" && !asked) {
        asked = true;
        permission = await device.requestPermission();
      }
      if (permission !== "granted" || stopped) return;
      if (!channelsMade.has(device)) {
        await device.prepareStaleChannel?.();
        channelsMade.add(device);
      }
      if (stopped) return;
      await device.scheduleLocal({
        id: STALE_NOTIFICATION_ID,
        at,
        title: STALE_TITLE,
        body: STALE_BODY,
        data: { route: SYNC_ROUTE },
      });
    } catch {
      // nothing scheduled; the in-app warning still works
    }
  }

  /** Many changes in one tick give one run: the last state wins. */
  function request(): void {
    if (stopped) return;
    dirty = true;
    if (running) return;
    running = true;
    void (async () => {
      await Promise.resolve();
      while (dirty && !stopped) {
        dirty = false;
        await apply();
      }
      running = false;
    })();
  }

  const unsubs: (() => void)[] = [];
  try {
    unsubs.push(
      layer.watchPendingCount((n) => {
        pending = n;
        request();
      }),
    );
  } catch {
    // unknown count: nothing is scheduled
  }
  try {
    unsubs.push(
      layer.watchOldestQueuedAt((at) => {
        oldest = oldestMs(at);
        request();
      }),
    );
  } catch {
    // unknown age: nothing is scheduled
  }
  try {
    unsubs.push(
      appState.subscribeChanges
        ? appState.subscribeChanges(() => request())
        : appState.subscribe(() => request()),
    );
  } catch {
    // no app-state events: changes of the queue still reschedule
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // nothing to do
        }
      }
      void safe(() => device.cancelLocal?.(STALE_NOTIFICATION_ID));
    },
  };
}
