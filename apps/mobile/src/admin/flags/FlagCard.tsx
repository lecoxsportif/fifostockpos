import type { ReactNode } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, MIN_TOUCH, styles as ui } from "../../auth/ui";
import { formatDateTime } from "../approvals/format";
import { FLAG_NOTE_MAX } from "../constants";
import { resolverLabel, typeLabel, type FlagRow } from "./model";
import { summarize } from "./summary";
import { hasNote, type ResolveForm, type Resolver } from "./useResolve";

/** One flag: type, state in words, time, summary and (when resolved) who, when and the note. */
export function FlagCard({
  flag,
  children,
  showType = true,
}: {
  flag: FlagRow;
  children?: ReactNode;
  showType?: boolean;
}) {
  return (
    <View testID={`flag-${flag.id}`} style={styles.card}>
      {showType ? (
        <Text style={styles.type}>{typeLabel(flag.type)}</Text>
      ) : null}
      <Text style={ui.label}>
        {flag.status === "open" ? "Status: Open" : "Status: Resolved"}
      </Text>
      <Text>{`Raised ${formatDateTime(flag.createdAt)}`}</Text>
      <Text>{summarize(flag.type, flag.details)}</Text>
      {flag.status === "resolved" ? (
        <View style={styles.gap}>
          <Text>{`Resolved by ${resolverLabel(flag.resolvedBy)}`}</Text>
          <Text>
            {flag.resolvedAt === null
              ? "Resolved time unknown"
              : `Resolved ${formatDateTime(flag.resolvedAt)}`}
          </Text>
          <Text>{`Note: ${flag.note ?? ""}`}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** The Resolve action of an open flag: a button, then the note field with Confirm and Cancel. */
export function ResolveSection({
  flagId,
  resolver,
}: {
  flagId: string;
  resolver: Resolver;
}) {
  const form = resolver.forms[flagId];
  if (resolver.denied) return null;
  if (!form)
    return (
      <Button title="Resolve" secondary onPress={() => resolver.open(flagId)} />
    );
  return (
    <ResolveFields
      form={form}
      onNote={(t) => resolver.setNote(flagId, t)}
      onConfirm={() => resolver.confirm(flagId)}
      onCancel={() => resolver.cancel(flagId)}
    />
  );
}

function ResolveFields({
  form,
  onNote,
  onConfirm,
  onCancel,
}: {
  form: ResolveForm;
  onNote: (t: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const blank = !hasNote(form.note);
  return (
    <View style={styles.gap}>
      <Text style={ui.label}>Resolution note</Text>
      <TextInput
        accessibilityLabel="Resolution note"
        multiline
        maxLength={FLAG_NOTE_MAX}
        value={form.note}
        onChangeText={onNote}
        editable={!form.busy}
        style={[ui.input, styles.note]}
      />
      {blank ? <Text>Enter a note to resolve this flag</Text> : null}
      {form.error ? <Alert>{form.error}</Alert> : null}
      <View accessibilityLiveRegion="polite">
        <Button
          title={form.busy ? "Resolving..." : "Confirm"}
          disabled={blank || form.busy}
          onPress={onConfirm}
        />
      </View>
      <Button
        title="Cancel"
        secondary
        disabled={form.busy}
        onPress={onCancel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 8 },
  card: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  type: { fontSize: 18, fontWeight: "700" },
  note: { minHeight: MIN_TOUCH * 2, textAlignVertical: "top" },
});
