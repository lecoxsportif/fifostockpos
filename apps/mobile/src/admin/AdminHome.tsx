import { router, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAuthState } from "../auth/provider";
import { ChangePasswordButton } from "../auth/ChangePasswordButton";
import { SignOutButton } from "../auth/SignOutButton";
import { MIN_TOUCH, styles as ui } from "../auth/ui";
import { AdminScreen } from "./AdminScreen";
import { badgeText, rowLabel } from "./badge";
import { useAdminConnection } from "./connection";
import { ADMIN_ENTRIES } from "./entries";

const NOUNS = {
  Approvals: { one: "pending submission", many: "pending submissions" },
  Flags: { one: "open flag", many: "open flags" },
} as const;

/** `/admin`: the eight entries as a list, with the two badges. */
export function AdminHome() {
  const state = useAuthState();
  const email = state.status === "signedIn" ? state.email : "";
  const { pendingCount, openFlagCount, refresh } = useAdminConnection();

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  const countOf = (name: string) =>
    name === "Approvals"
      ? pendingCount
      : name === "Flags"
        ? openFlagCount
        : null;

  return (
    <AdminScreen title="Admin home" home>
      <Text style={ui.sub}>{`Signed in as ${email}`}</Text>
      <View style={{ gap: 8 }}>
        {ADMIN_ENTRIES.map((entry) => {
          const count = countOf(entry.name);
          const noun =
            entry.name in NOUNS
              ? NOUNS[entry.name as keyof typeof NOUNS]
              : null;
          const badge = noun ? badgeText(count) : null;
          return (
            <Pressable
              key={entry.name}
              accessibilityRole="link"
              accessibilityLabel={rowLabel(
                entry.name,
                noun ? count : null,
                noun,
              )}
              onPress={() => router.push(entry.href as never)}
              style={styles.row}
            >
              <Text style={styles.rowText}>{entry.name}</Text>
              {badge ? <Text style={styles.badge}>{badge}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      <ChangePasswordButton />
      <SignOutButton />
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
  },
  rowText: { fontSize: 18 },
  badge: {
    minWidth: 28,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "700",
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 14,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
});
