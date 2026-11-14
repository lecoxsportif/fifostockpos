import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Alert, styles } from "../../auth/ui";
import type { FailedEntry, SubmissionEntry } from "./buildSubmissionList";

/** A secondary button with its own accessibility label (it names the item). */
export function ActionButton({
  title,
  label,
  onPress,
  disabled,
}: {
  title: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        styles.buttonSecondary,
        disabled && styles.buttonDisabled,
      ]}
    >
      <Text style={styles.buttonTextSecondary}>{title}</Text>
    </Pressable>
  );
}

export function SubmissionCard({ entry }: { entry: SubmissionEntry }) {
  const [expanded, setExpanded] = useState(false);
  const reason = entry.approval?.reason ?? null;
  return (
    <View testID={`submission-${entry.id}`} style={local.card}>
      <Text style={local.name}>{entry.itemName}</Text>
      <Text style={local.line}>{`Quantity: ${entry.quantity}`}</Text>
      <Text style={local.line}>{entry.dateLine}</Text>
      {entry.source ? (
        <Text style={local.line}>{`Source: ${entry.source}`}</Text>
      ) : null}
      <Text style={local.status}>{entry.sync}</Text>
      {entry.photoWaiting ? (
        <Text style={local.line}>Photo waiting to upload</Text>
      ) : null}
      {entry.approval ? (
        <Text style={local.line}>{entry.approval.label}</Text>
      ) : null}
      {reason ? (
        <>
          <Text style={local.line}>
            {`Reason: ${expanded ? reason.full : reason.preview}`}
          </Text>
          {reason.truncated ? (
            <ActionButton
              title={expanded ? "Show less" : "Show full reason"}
              label={expanded ? "Show less" : "Show full reason"}
              onPress={() => setExpanded((e) => !e)}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

export interface FailedState {
  busy: "retry" | "dismiss" | null;
  message: string | null;
  fileGone: boolean;
}

export function FailedCard({
  entry,
  state,
  onRetry,
  onDismiss,
}: {
  entry: FailedEntry;
  state: FailedState;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const busy = state.busy !== null;
  const name = entry.title;
  return (
    <View testID={`failed-${entry.failedId}`} style={local.card}>
      <Text style={local.name}>{entry.title}</Text>
      {entry.lines.map((line) => (
        <Text key={line} style={local.line}>
          {line}
        </Text>
      ))}
      <Text style={local.status}>Upload failed</Text>
      <Text style={local.line}>{entry.reasonText}</Text>
      {entry.errorCode ? (
        <Text style={local.line}>{`Error code: ${entry.errorCode}`}</Text>
      ) : null}
      {state.fileGone ? (
        <Text style={local.line}>
          The photo file is gone. Dismiss this and buy again.
        </Text>
      ) : null}
      {state.message ? <Alert>{state.message}</Alert> : null}
      {entry.canRetry && !state.fileGone ? (
        <ActionButton
          title={state.busy === "retry" ? "Retrying..." : "Retry"}
          label={`Retry upload of ${name}`}
          disabled={busy}
          onPress={onRetry}
        />
      ) : null}
      <ActionButton
        title="Dismiss"
        label={`Dismiss upload of ${name}`}
        disabled={busy}
        onPress={onDismiss}
      />
    </View>
  );
}

const local = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    padding: 12,
    gap: 4,
  },
  name: { fontSize: 18, fontWeight: "700", color: "#222" },
  line: { fontSize: 16, color: "#222" },
  status: { fontSize: 16, fontWeight: "600", color: "#222" },
});
