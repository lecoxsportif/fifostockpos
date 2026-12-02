import { Redirect, Stack } from "expo-router";
import { useEffect, type ReactNode } from "react";
import { Text, View } from "react-native";
import { AuthProvider, homeHref, useAuthState } from "./provider";
import type { Access, AuthState } from "./types";
import type { AuthService } from "./service";
import { SyncHeader } from "../sync/SyncHeader";
import {
  PushTapRouter,
  StaleUploadNotifier,
} from "../notifications/components";
import type { PushDevice } from "../notifications/device";
import { clearPendingTap, peekPendingTarget } from "../notifications/tap";

/**
 * The user's home, or the low-stock list when a push was tapped before they were signed in. The
 * remembered tap is forgotten once a signed-in user has been routed (an Admin to the list,
 * anyone else home).
 */
function useLandingHref(state: AuthState): string {
  const target = peekPendingTarget(state);
  const signedIn = state.status === "signedIn";
  useEffect(() => {
    if (signedIn) clearPendingTap();
  }, [signedIn]);
  return target ?? homeHref(state);
}

/** Providers plus the Loading gate: no route renders (or redirects) until storage is read. */
export function RootGate({
  service,
  pushDevice,
}: {
  service: AuthService;
  /** Opens the low-stock list when a push is tapped (#61); absent in tests that do not need it. */
  pushDevice?: PushDevice;
}) {
  return (
    <AuthProvider service={service}>
      <Gate pushDevice={pushDevice} />
    </AuthProvider>
  );
}

function Gate({ pushDevice }: { pushDevice?: PushDevice }) {
  const state = useAuthState();
  if (state.status === "loading") return <Text>Loading</Text>;
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      {pushDevice ? <PushTapRouter device={pushDevice} /> : null}
      {pushDevice ? <StaleUploadNotifier device={pushDevice} /> : null}
    </>
  );
}

/** `/`: always on to the user's home. */
export function HomeRedirect() {
  return <Redirect href={useLandingHref(useAuthState())} />;
}

/** (auth) group: only for signed-out users. */
export function AuthGroupLayout() {
  const state = useAuthState();
  const href = useLandingHref(state);
  if (state.status === "signedIn") return <Redirect href={href} />;
  return <Stack screenOptions={{ headerShown: false }} />;
}

/** (app) group: only for signed-in users. */
export function AppGroupLayout() {
  const state = useAuthState();
  if (state.status !== "signedIn") return <Redirect href="/sign-in" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}

/** A role's group renders only for that role; anyone else goes to their own home. */
export function RoleGroupLayout({ role }: { role: Access }) {
  const state = useAuthState();
  if (state.status !== "signedIn") return <Redirect href="/sign-in" />;
  if (state.access !== role) return <Redirect href={homeHref(state)} />;
  // The sync header (#35) is mounted once per group; Admin has none (it needs a connection).
  return (
    <View style={{ flex: 1 }}>
      {role === "cashier" || role === "buyer" ? <SyncHeader /> : null}
      <Stack screenOptions={{ headerShown: false }} />
    </View>
  );
}

/** `/sync-status`: Cashier and Buyer only; anyone else goes to their own home. */
export function StaffGuard({ children }: { children: ReactNode }) {
  const state = useAuthState();
  if (state.status !== "signedIn") return <Redirect href="/sign-in" />;
  if (state.access !== "cashier" && state.access !== "buyer")
    return <Redirect href={homeHref(state)} />;
  return <>{children}</>;
}

/** `/no-access` stays only for No access users. */
export function NoAccessGuard({ children }: { children: ReactNode }) {
  const state = useAuthState();
  if (state.status !== "signedIn") return <Redirect href="/sign-in" />;
  if (state.access !== "none") return <Redirect href={homeHref(state)} />;
  return <>{children}</>;
}
