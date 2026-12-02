import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import {
  reactNativeAppState,
  useAuthState,
  useDataLayer,
  type AppStateSource,
} from "../auth/provider";
import type { PushDevice } from "./device";
import type { PushRegistrar } from "./registrar";
import { startStaleScheduler } from "./stale";
import { handleStaleTap, handleTap } from "./tap";

/**
 * Mounted in the Admin group. Asks for the notification permission and registers the device, for
 * an active Admin only: for anyone else (a Cashier or Buyer who opens an Admin URL) it renders
 * nothing and calls nothing, so they never see the permission prompt.
 */
export function PushRegistration({
  registrar,
  appState = reactNativeAppState,
}: {
  registrar: PushRegistrar;
  appState?: AppStateSource;
}) {
  const state = useAuthState();
  const isAdmin = state.status === "signedIn" && state.access === "admin";
  useEffect(() => {
    if (!isAdmin) return;
    void registrar.register();
    // The token can change; check again whenever the app returns to the foreground.
    return appState.subscribe(() => void registrar.register());
  }, [isAdmin, registrar, appState]);
  return null;
}

/**
 * Mounted once at the root. Opens the low-stock list when a push is tapped: while the app runs,
 * from the background, or when the tap started the app.
 */
export function PushTapRouter({ device }: { device: PushDevice }) {
  const router = useRouter();
  const state = useAuthState();
  // The listener must see the current state and router without being re-subscribed.
  const latest = useRef({
    state,
    push: (href: string) => router.push(href as never),
  });
  latest.current = { state, push: (href) => router.push(href as never) };

  useEffect(() => {
    const deliver = (data: Record<string, unknown>) => {
      handleTap(data, latest.current.state, latest.current.push);
      handleStaleTap(data, latest.current.state, latest.current.push);
    };
    const unsubscribe = device.onTap(deliver);
    let alive = true;
    device
      .takeLaunchTap()
      .then((data) => {
        if (alive && data) deliver(data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [device]);
  return null;
}

/**
 * Mounted at the root (#163). While a Cashier or Buyer is signed in (they alone have a data
 * layer) it keeps the local "waiting too long to upload" notification in step with the queue.
 * Sign-out, or an access change, removes the layer: the notification is cancelled and the watches
 * stop.
 */
export function StaleUploadNotifier({
  device,
  appState = reactNativeAppState,
}: {
  device: PushDevice;
  appState?: AppStateSource;
}) {
  const layer = useDataLayer();
  useEffect(() => {
    if (!layer) return;
    const scheduler = startStaleScheduler({ device, layer, appState });
    return () => scheduler.stop();
  }, [layer, device, appState]);
  return null;
}
