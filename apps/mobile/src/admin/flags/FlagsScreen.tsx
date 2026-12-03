import { router } from "expo-router";
import { useState, type ReactNode } from "react";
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
import { FlagCard, ResolveSection } from "./FlagCard";
import { FLAG_TYPES, TYPE_LABEL, type FlagType } from "./model";
import { getPushSource } from "../../runtime";
import { useActive } from "./useActive";
import { useFlagList, type FlagList } from "./useFlagList";
import { useResolve } from "./useResolve";

type Mode = "open" | "history";

const emptyText = (view: Mode, filtered: boolean) =>
  view === "open"
    ? filtered
      ? "No open flags of this type"
      : "No open flags"
    : filtered
      ? "No resolved flags of this type"
      : "No resolved flags yet";

/** A choice that is marked by words (a tick and bold text) as well as by colour. */
function Choice({
  label,
  selected,
  role,
  onPress,
}: {
  label: string;
  selected: boolean;
  role: "tab" | "radio";
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === "tab" ? { selected } : { checked: selected }}
      onPress={onPress}
      style={[styles.choice, selected && styles.choiceOn]}
    >
      <Text style={selected ? styles.choiceOnText : styles.choiceText}>
        {selected ? `✓ ${label}` : label}
      </Text>
    </Pressable>
  );
}

/** `/admin/flags`. The resolve forms live here, above `AdminScreen`, so they survive the offline view. */
export function FlagsScreen() {
  const { status, reportError, refresh: refreshBadge } = useAdminConnection();
  const active = useActive();
  const online = status === "online";
  const [view, setView] = useState<Mode>("open");
  const [type, setType] = useState<FlagType | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const open = useFlagList({
    status: "open",
    type,
    enabled: active && online && view === "open",
    poll: true,
    reportError,
    push: getPushSource(),
  });
  const history = useFlagList({
    status: "resolved",
    type,
    enabled: active && online && view === "history",
    poll: false,
    reportError,
  });
  const list = view === "open" ? open : history;

  const resolver = useResolve({
    onDone: (message, change) => {
      setResult(message);
      if (change.resolved) open.drop(change.flagId);
      if (change.reload) {
        open.reload();
        history.reload();
      }
    },
  });

  const pull = () => {
    refreshBadge();
    list.reload();
  };

  return (
    <AdminScreen title="Flags" onRefresh={pull}>
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {result === null ? null : (
          <View style={styles.result}>
            <Text style={styles.resultText}>{result}</Text>
            <Button title="Dismiss" secondary onPress={() => setResult(null)} />
          </View>
        )}
      </View>
      <View style={styles.wrap} accessibilityRole="tablist">
        <Choice
          role="tab"
          label="Open"
          selected={view === "open"}
          onPress={() => setView("open")}
        />
        <Choice
          role="tab"
          label="History"
          selected={view === "history"}
          onPress={() => setView("history")}
        />
      </View>
      <Text style={styles.heading}>Type</Text>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        <Choice
          role="radio"
          label="All"
          selected={type === null}
          onPress={() => setType(null)}
        />
        {FLAG_TYPES.map((t) => (
          <Choice
            key={t}
            role="radio"
            label={TYPE_LABEL[t]}
            selected={type === t}
            onPress={() => setType(t)}
          />
        ))}
      </View>
      <FlagListView
        list={list}
        view={view}
        filtered={type !== null}
        renderActions={(id) =>
          view === "open" ? (
            <View style={styles.gap}>
              <ResolveSection flagId={id} resolver={resolver} />
            </View>
          ) : null
        }
      />
    </AdminScreen>
  );
}

function FlagListView({
  list,
  view,
  filtered,
  renderActions,
}: {
  list: FlagList;
  view: Mode;
  filtered: boolean;
  renderActions: (id: string) => ReactNode;
}) {
  if (list.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel="Loading flags" />
        <Text>Loading flags...</Text>
      </View>
    );
  if (list.phase === "error")
    return (
      <View style={styles.gap}>
        <Alert>Could not load flags</Alert>
        <Button title="Retry" onPress={list.retry} />
      </View>
    );
  return (
    <View style={styles.gap}>
      {list.refreshFailed ? <Alert>Could not refresh the list</Alert> : null}
      {list.rows.length === 0 ? <Text>{emptyText(view, filtered)}</Text> : null}
      {list.rows.map((flag) => (
        <FlagCard key={flag.id} flag={flag}>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="View record"
            onPress={() => router.push(`/admin/flags/${flag.id}` as never)}
            style={styles.link}
          >
            <Text style={styles.linkText}>View record</Text>
          </Pressable>
          {renderActions(flag.id)}
        </FlagCard>
      ))}
      {list.moreError ? <Alert>Could not load more flags</Alert> : null}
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
  gap: { gap: 12 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  heading: { fontSize: 14, fontWeight: "600" },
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
  link: {
    minHeight: MIN_TOUCH,
    justifyContent: "center",
  },
  linkText: {
    fontSize: 16,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  result: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  resultText: { fontSize: 16, fontWeight: "600" },
});
