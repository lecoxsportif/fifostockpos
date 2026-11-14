import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert as NativeAlert,
  BackHandler,
  FlatList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useDataLayer } from "../../auth/provider";
import { Button, Heading, Screen, styles } from "../../auth/ui";
import { PhotoFileMissingError, ValidationError } from "../../db";
import {
  DISMISS_MESSAGE,
  buildSubmissionList,
  type FailedEntry,
  type ListEntry,
} from "./buildSubmissionList";
import {
  FailedCard,
  SubmissionCard,
  type FailedState,
} from "./SubmissionCards";
import { useSubmissionSources } from "./useSubmissionSources";

const IDLE: FailedState = { busy: null, message: null, fileGone: false };

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/intake");
}

export function SubmissionsScreen() {
  const layer = useDataLayer();
  const sources = useSubmissionSources();

  // The Android hardware back button does what Back does.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        goBack();
        return true;
      });
      return () => sub.remove();
    }, []),
  );

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [states, setStates] = useState<Record<string, FailedState>>({});
  // Per-id guards: one call per press, and none again after a call that worked
  // (the list updates a moment later).
  const inFlight = useRef(new Set<string>());
  const retried = useRef(new Set<string>());
  const dismissed = useRef(new Set<string>());

  const patch = (id: string, change: Partial<FailedState>) => {
    if (!alive.current) return;
    setStates((s) => ({ ...s, [id]: { ...(s[id] ?? IDLE), ...change } }));
  };

  const retry = async (entry: FailedEntry) => {
    const id = entry.failedId;
    if (!layer || inFlight.current.has(id) || retried.current.has(id)) return;
    inFlight.current.add(id);
    retried.current.add(id);
    patch(id, { busy: "retry", message: null });
    try {
      await layer.submissions.retryFailedPhoto(id);
      // The failed entry goes when the list updates; its buttons stay disabled.
      inFlight.current.delete(id);
    } catch (error) {
      inFlight.current.delete(id);
      if (error instanceof PhotoFileMissingError) {
        retried.current.delete(id);
        patch(id, { busy: null, fileGone: true });
      } else if (error instanceof ValidationError) {
        // Already retried or removed: the list simply updates.
        patch(id, { busy: null });
      } else {
        retried.current.delete(id);
        patch(id, { busy: null, message: "Could not retry. Try again." });
      }
    }
  };

  const confirmDismiss = async (id: string) => {
    if (!layer || inFlight.current.has(id) || dismissed.current.has(id)) return;
    inFlight.current.add(id);
    dismissed.current.add(id);
    patch(id, { busy: "dismiss", message: null });
    try {
      await layer.failedUploads.dismiss(id);
      inFlight.current.delete(id);
    } catch {
      inFlight.current.delete(id);
      dismissed.current.delete(id);
      patch(id, { busy: null, message: "Could not dismiss. Try again." });
    }
  };

  const askDismiss = (entry: FailedEntry) => {
    NativeAlert.alert("Dismiss this upload?", DISMISS_MESSAGE[entry.reason], [
      { text: "Cancel", style: "cancel" },
      {
        text: "Dismiss",
        style: "destructive",
        onPress: () => void confirmDismiss(entry.failedId),
      },
    ]);
  };

  const entries = useMemo(
    () =>
      sources.status === "ready"
        ? buildSubmissionList({
            mine: sources.mine,
            failed: sources.failed,
            photos: sources.photos,
          })
        : [],
    [sources],
  );

  if (sources.status === "loading") {
    return (
      <Screen>
        <Heading>My submissions</Heading>
        <Text style={styles.sub}>Loading submissions...</Text>
        <Button title="Back" secondary onPress={goBack} />
      </Screen>
    );
  }
  if (sources.status === "error") {
    return (
      <Screen>
        <Heading>My submissions</Heading>
        <Text style={styles.sub}>Could not load your submissions.</Text>
        <Button title="Back" secondary onPress={goBack} />
      </Screen>
    );
  }
  if (entries.length === 0) {
    return (
      <Screen>
        <Heading>My submissions</Heading>
        <Text style={styles.sub}>No submissions yet.</Text>
        <Text style={styles.sub}>Purchases you save will appear here.</Text>
        <Button title="Back" secondary onPress={goBack} />
      </Screen>
    );
  }

  const renderItem = ({ item }: { item: ListEntry }) => {
    switch (item.kind) {
      case "heading":
        return <Heading>Failed uploads</Heading>;
      case "failed":
        return (
          <FailedCard
            entry={item}
            state={states[item.failedId] ?? IDLE}
            onRetry={() => void retry(item)}
            onDismiss={() => askDismiss(item)}
          />
        );
      case "submission":
        return <SubmissionCard entry={item} />;
    }
  };

  return (
    <View style={local.screen}>
      <Heading>My submissions</Heading>
      <FlatList
        testID="submissions-list"
        style={local.list}
        data={entries}
        keyExtractor={(e) => e.key}
        renderItem={renderItem}
        initialNumToRender={10}
        windowSize={5}
        ItemSeparatorComponent={Gap}
      />
      <Button title="Back" secondary onPress={goBack} />
    </View>
  );
}

const Gap = () => <View style={local.gap} />;

const local = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 12 },
  list: { flex: 1 },
  gap: { height: 12 },
});
