import { router, usePathname } from "expo-router";
import { useEffect, useRef, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDataLayer, type AppStateSource } from "../auth/provider";
import { MIN_TOUCH } from "../auth/ui";
import { failedText, formatSyncedAgo, pendingText } from "./format";
import { SyncIcon } from "./SyncIcon";
import { useSyncSummary } from "./useSyncSummary";

function Part({
  icon,
  children,
  live,
}: {
  icon?: "online" | "offline" | "warning";
  children: string;
  live?: boolean;
}) {
  const body: ReactNode = (
    <>
      {icon ? <SyncIcon kind={icon} /> : null}
      <Text style={styles.text}>{children}</Text>
    </>
  );
  return (
    <View
      style={styles.part}
      accessibilityLiveRegion={live ? "polite" : undefined}
    >
      {body}
    </View>
  );
}

/**
 * The sync indicator at the top of every Cashier and Buyer screen (#35). Rendered once
 * by the role group layout; nothing for a user without a data layer (Admin).
 */
export function SyncHeader({ appState }: { appState?: AppStateSource } = {}) {
  const layer = useDataLayer();
  const summary = useSyncSummary(layer, appState);
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const pushed = useRef(false);
  // One push per visit: the guard is lifted only when the user is back on a screen
  // below the details, so a slow double tap cannot stack it twice.
  useEffect(() => {
    if (pathname !== "/sync-status") pushed.current = false;
  }, [pathname]);

  if (!layer) return null;
  const top = { paddingTop: insets.top + 8 };

  if (summary.statusUnavailable) {
    return (
      <View testID="sync-header" style={[styles.bar, top]}>
        <Text style={styles.text}>Sync status unavailable</Text>
      </View>
    );
  }

  const { status, pending, failedRows, stale, now } = summary;
  const failed = failedRows?.length ?? 0;
  const labels: string[] = [];
  if (status) labels.push(status.connected ? "Online" : "Offline");
  if (status) labels.push(formatSyncedAgo(status.lastSyncedAt, now));
  if (pending !== null) labels.push(pendingText(pending));
  if (failed > 0) labels.push(failedText(failed));
  if (stale) labels.push("Waiting too long");

  const open = () => {
    if (pushed.current) return;
    pushed.current = true;
    router.push("/sync-status");
  };

  return (
    <Pressable
      testID="sync-header"
      accessibilityRole="link"
      accessibilityLabel={`Sync status: ${labels.join(", ")}`}
      accessibilityHint="Opens sync details"
      onPress={open}
      style={[styles.bar, top]}
    >
      {status ? (
        <Part icon={status.connected ? "online" : "offline"} live>
          {status.connected ? "Online" : "Offline"}
        </Part>
      ) : null}
      {status ? <Part>{formatSyncedAgo(status.lastSyncedAt, now)}</Part> : null}
      {pending !== null ? <Part>{pendingText(pending)}</Part> : null}
      {failed > 0 ? <Part icon="warning">{failedText(failed)}</Part> : null}
      <View accessibilityLiveRegion="polite">
        {stale ? <Part icon="warning">Waiting too long</Part> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: MIN_TOUCH,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    rowGap: 4,
    paddingHorizontal: 16,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#555",
    backgroundColor: "#f4f4f4",
  },
  part: { flexDirection: "row", alignItems: "center", gap: 6 },
  text: { fontSize: 14, color: "#222" },
});
