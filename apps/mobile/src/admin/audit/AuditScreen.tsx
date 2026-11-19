import { router } from "expo-router";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Alert, Button, MIN_TOUCH } from "../../auth/ui";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import {
  ACTION_LABEL,
  AUDIT_ACTIONS,
  actionLabel,
  actorLabel,
  targetLabel,
  whenLabel,
  type AuditAction,
  type AuditRow,
} from "./model";
import { useAuditList } from "./useAuditList";

/** A choice that is marked by words (a tick and bold text) as well as by colour. */
function Choice({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.choice, selected && styles.choiceOn]}
    >
      <Text style={selected ? styles.choiceOnText : styles.choiceText}>
        {selected ? `✓ ${label}` : label}
      </Text>
    </Pressable>
  );
}

/** One entry as shown in the list and at the top of the detail. */
export function AuditSummary({ row }: { row: AuditRow }) {
  return (
    <View style={styles.gap}>
      <Text style={styles.action}>{actionLabel(row.action)}</Text>
      <Text>{actorLabel(row)}</Text>
      <Text>{targetLabel(row)}</Text>
      <Text>{whenLabel(row)}</Text>
    </View>
  );
}

/**
 * `/admin/audit`: read-only. The filter lives here, above `AdminScreen`, so it survives the
 * offline view; the list under it loads again when the connection returns.
 */
export function AuditScreen() {
  const [action, setAction] = useState<AuditAction | null>(null);
  const reloadRef = useRef<() => void>(() => {});
  return (
    <AdminScreen title="Audit" onRefresh={() => reloadRef.current()}>
      <Text style={styles.heading}>Action</Text>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        <Choice
          label="All"
          selected={action === null}
          onPress={() => setAction(null)}
        />
        {AUDIT_ACTIONS.map((a) => (
          <Choice
            key={a}
            label={ACTION_LABEL[a]}
            selected={action === a}
            onPress={() => setAction(a)}
          />
        ))}
      </View>
      <AuditList action={action} reloadRef={reloadRef} />
    </AdminScreen>
  );
}

function AuditList({
  action,
  reloadRef,
}: {
  action: AuditAction | null;
  reloadRef: { current: () => void };
}) {
  const { reportError } = useAdminConnection();
  const list = useAuditList({ action, reportError });
  reloadRef.current = list.reload;

  if (list.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel="Loading audit log" />
        <Text>Loading audit log...</Text>
      </View>
    );
  if (list.phase === "error")
    return (
      <View style={styles.gap}>
        <Alert>Could not load the audit log</Alert>
        <Button title="Retry" onPress={list.retry} />
      </View>
    );
  return (
    <View style={styles.gap}>
      {list.refreshFailed ? <Alert>Could not refresh the list</Alert> : null}
      {list.rows.length === 0 ? (
        <Text>
          {action === null ? "No audit entries yet" : "No entries of this type"}
        </Text>
      ) : null}
      {list.rows.map((row) => (
        <Pressable
          key={row.id}
          testID={`audit-${row.id}`}
          accessibilityRole="link"
          onPress={() => router.push(`/admin/audit/${row.id}` as never)}
          style={styles.card}
        >
          <AuditSummary row={row} />
        </Pressable>
      ))}
      {list.moreError ? <Alert>Could not load more entries</Alert> : null}
      {list.hasMore ? (
        <Button
          title={list.loadingMore ? "Loading..." : "Load more"}
          disabled={list.loadingMore}
          onPress={list.loadMore}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 6 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  heading: { fontSize: 14, fontWeight: "600" },
  action: { fontSize: 16, fontWeight: "700" },
  card: {
    minHeight: MIN_TOUCH,
    gap: 6,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  choice: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  choiceOn: { backgroundColor: "#222" },
  choiceText: { color: "#222", fontSize: 16, fontWeight: "600" },
  choiceOnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
});
