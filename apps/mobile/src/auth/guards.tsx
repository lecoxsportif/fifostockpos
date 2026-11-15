import { Redirect, Stack } from "expo-router";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { AuthProvider, homeHref, useAuthState } from "./provider";
import type { Access } from "./types";
import type { AuthService } from "./service";
import { SyncHeader } from "../sync/SyncHeader";

/** Providers plus the Loading gate: no route renders (or redirects) until storage is read. */
export function RootGate({ service }: { service: AuthService }) {
  return (
    <AuthProvider service={service}>
      <Gate />
    </AuthProvider>
  );
}

function Gate() {
  const state = useAuthState();
  if (state.status === "loading") return <Text>Loading</Text>;
  return <Stack screenOptions={{ headerShown: false }} />;
}

/** `/`: always on to the user's home. */
export function HomeRedirect() {
  return <Redirect href={homeHref(useAuthState())} />;
}

/** (auth) group: only for signed-out users. */
export function AuthGroupLayout() {
  const state = useAuthState();
  if (state.status === "signedIn") return <Redirect href={homeHref(state)} />;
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
