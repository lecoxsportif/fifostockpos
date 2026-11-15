import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SYNC_NOW_TIMEOUT_MS, type FailedUploadRow } from "../db";
import {
  homeOf,
  useAuthState,
  useDataLayer,
  type AppStateSource,
} from "../auth/provider";
import { Alert, Button, Heading, styles as ui } from "../auth/ui";
import { formatDate, parseTimestamp } from "../intake/submissions/format";
import {
  formatLastSynced,
  formatWaited,
  pendingText,
  reasonLabel,
  tableLabel,
} from "./format";
import { SyncIcon } from "./SyncIcon";
import { useSyncSummary } from "./useSyncSummary";

type Outcome = { text: string; alert: boolean } | null;

const FAILED_TEXT = "Sync failed. Check the connection and try again.";

function outcomeOf(result: unknown): NonNullable<Outcome> {
  const kind =
    typeof result === "object" && result !== null
      ? (result as { kind?: unknown }).kind
      : undefined;
  if (kind === "done") {
    const pending = (result as { pending: number }).pending;
    return {
      alert: false,
      text:
        pending > 0
          ? `Sync complete. ${pending} still waiting to upload.`
          : "Sync complete. Nothing is waiting to upload.",
    };
  }
  if (kind === "offline")
    return {
      alert: false,
      text: "You are offline. Connect to the internet and try again.",
    };
  if (kind === "timeout")
    return {
      alert: false,
      text: `Sync is taking longer than ${SYNC_NOW_TIMEOUT_MS / 1000} s. It keeps trying in the background.`,
    };
  return { alert: true, text: FAILED_TEXT };
}

const byNewest = (a: FailedUploadRow, b: FailedUploadRow) =>
  (parseTimestamp(b.failedAt) ?? 0) - (parseTimestamp(a.failedAt) ?? 0);

function FailedEntry({ row }: { row: FailedUploadRow }) {
  return (
    <View testID={`sync-failed-${row.id}`} style={local.entry}>
      <Text style={ui.label}>{tableLabel(row.tableName)}</Text>
      <Text style={ui.sub}>{formatDate(row.failedAt)}</Text>
      <Text style={ui.sub}>{reasonLabel(row.reason)}</Text>
      {row.errorCode !== null ? (
        <Text style={ui.sub}>{`Error code: ${row.errorCode}`}</Text>
      ) : null}
    </View>
  );
}

/** `/sync-status`: the header's facts in full, the failed uploads and Sync now (#35). */
export function SyncDetailsScreen({
  appState,
}: { appState?: AppStateSource } = {}) {
  const state = useAuthState();
  const layer = useDataLayer();
  const { status, statusUnavailable, pending, failedRows, oldest, now, stale } =
    useSyncSummary(layer, appState);
  const access = state.status === "signedIn" ? state.access : null;

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const busy = useRef(false);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const syncNow = async () => {
    if (busy.current || !layer) return;
    busy.current = true;
    setRunning(true);
    setOutcome(null);
    let next: NonNullable<Outcome>;
    try {
      next = outcomeOf(await layer.syncNow());
    } catch {
      next = outcomeOf(null);
    }
    busy.current = false;
    if (!alive.current) return;
    setRunning(false);
    setOutcome(next);
  };

  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace(homeOf(access ?? "none"));
  };

  const connected = status?.connected === true;
  const syncing =
    running || status?.uploading === true || status?.downloading === true;
  const failed = failedRows ?? [];
  const waited =
    pending !== null && pending > 0 && oldest !== null
      ? formatWaited(now - oldest)
      : null;

  return (
    <ScrollView contentContainerStyle={local.content}>
      <Heading>Sync status</Heading>
      {statusUnavailable ? (
        <Text style={ui.sub}>Sync status unavailable</Text>
      ) : status ? (
        <>
          <View style={local.row}>
            <SyncIcon kind={connected ? "online" : "offline"} />
            <Text style={ui.sub}>{connected ? "Online" : "Offline"}</Text>
          </View>
          {!connected ? (
            <Text style={ui.notice}>
              You are offline. Your work is saved on this phone and is sent when
              the connection returns.
            </Text>
          ) : null}
          <Text style={ui.sub}>
            {formatLastSynced(status.lastSyncedAt, now)}
          </Text>
        </>
      ) : null}
      {pending !== null ? (
        <Text style={ui.sub}>{pendingText(pending)}</Text>
      ) : null}
      {waited !== null ? (
        stale ? (
          <Alert>{`Waiting too long. The oldest has waited ${waited}.`}</Alert>
        ) : (
          <Text style={ui.sub}>{`The oldest has waited ${waited}.`}</Text>
        )
      ) : null}
      {failed.length > 0 ? (
        <View style={local.list}>
          <Text accessibilityRole="header" style={ui.label}>
            Failed to upload
          </Text>
          {[...failed].sort(byNewest).map((row) => (
            <FailedEntry key={row.id} row={row} />
          ))}
          {access === "buyer" ? (
            <>
              <Text style={ui.sub}>
                To retry or dismiss, open My submissions.
              </Text>
              <Button
                title="My submissions"
                secondary
                onPress={() => router.push("/intake/submissions")}
              />
            </>
          ) : null}
        </View>
      ) : null}
      <Button
        title={syncing ? "Syncing..." : "Sync now"}
        disabled={!connected || syncing}
        onPress={() => void syncNow()}
      />
      {!connected && status ? (
        <Text style={ui.sub}>Connect to the internet to sync.</Text>
      ) : null}
      {outcome ? (
        outcome.alert ? (
          <Alert>{outcome.text}</Alert>
        ) : (
          <Text accessibilityLiveRegion="polite" style={ui.sub}>
            {outcome.text}
          </Text>
        )
      ) : null}
      <Button title="Back" secondary onPress={back} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 24, gap: 12, flexGrow: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  list: { gap: 8 },
  entry: {
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
    gap: 2,
  },
});
