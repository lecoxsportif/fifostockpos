import { router } from "expo-router";
import type { ReactNode } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SignOutButton } from "../auth/SignOutButton";
import { Alert, Button, Heading } from "../auth/ui";
import { useAdminConnection } from "./connection";

export const OFFLINE_MESSAGE = "you need an internet connection";

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/admin");
}

/**
 * The frame of every Admin screen. Offline is decided here, so the navigator and the open
 * route stay as they are and the same screen returns on recovery.
 */
export function AdminScreen({
  title,
  home,
  children,
  onRefresh,
}: {
  title: string;
  home?: boolean;
  children?: ReactNode;
  /** Pull-to-refresh for a screen that has a list; not offered while offline. */
  onRefresh?: () => void;
}) {
  const { status, refreshing, refresh } = useAdminConnection();
  const offline = status === "offline";
  return (
    <ScrollView
      testID="admin-scroll"
      style={{ flex: 1 }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh && !offline ? (
          <RefreshControl refreshing={false} onRefresh={onRefresh} />
        ) : undefined
      }
    >
      <Heading>{title}</Heading>
      {offline ? (
        <View style={styles.gap}>
          <View accessibilityLiveRegion="assertive">
            <Alert>{OFFLINE_MESSAGE}</Alert>
          </View>
          <Button
            title={refreshing ? "Checking..." : "Try again"}
            disabled={refreshing}
            onPress={refresh}
          />
          {home ? null : <Button title="Back" secondary onPress={goBack} />}
          <SignOutButton />
        </View>
      ) : (
        <>
          {home ? null : <Button title="Back" secondary onPress={goBack} />}
          {children}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, padding: 24, gap: 12, justifyContent: "center" },
  gap: { gap: 12 },
});

/** A section that has no content yet: the title and `Back` only. */
export function AdminPlaceholder({ title }: { title: string }) {
  return <AdminScreen title={title} />;
}
