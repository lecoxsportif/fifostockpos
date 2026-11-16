import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, MIN_TOUCH, styles as ui } from "../../auth/ui";
import { ADJUST_REASON_MAX } from "../constants";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  validateAdjustment,
  type Category,
} from "./change";
import type { Preview } from "./preview";
import { batchLabel, type Batch, type BatchStatus } from "./rows";

export interface FormState {
  batchId: string;
  category: Category | null;
  change: string;
  reason: string;
  /** `Review change` was pressed once: errors now update while typing. */
  submitted: boolean;
  step: "fields" | "preview";
  /** Made once when the form opens and sent again by every retry of this form. */
  adjustmentId: string;
  /** A call got no answer: it may have worked. */
  unknown: boolean;
  /** Failure texts from the last call. */
  errors: string[];
  notice: string | null;
  /** The batch as it was when the preview opened. */
  snapshot: { remaining: number; status: BatchStatus } | null;
  /** The checked change of the preview. */
  value: number | null;
  /** The lines of the preview, fixed when it opened (a retry shows what was confirmed). */
  preview: Preview | null;
}

export const STATUS_WORD: Record<BatchStatus, string> = {
  active: "Active",
  queued: "Queued",
  depleted: "Depleted",
};

export function AdjustForm({
  form,
  batch,
  busy,
  onChange,
  onReview,
  onEdit,
  onCancel,
  onConfirm,
}: {
  form: FormState;
  batch: Batch;
  busy: boolean;
  onChange: (patch: Partial<FormState>) => void;
  onReview: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id8 = batchLabel(batch.id);
  const checked = validateAdjustment(
    form,
    batch.quantityRemaining,
    batch.quantityPurchased,
  );
  const errors = form.submitted ? checked.errors : {};

  const failures = form.errors.map((m) => <Alert key={m}>{m}</Alert>);

  if (form.step === "preview" && form.value !== null && form.preview) {
    const p = form.preview;
    return (
      <View testID={`adjust-form-${batch.id}`} style={styles.box}>
        <Text>{`Batch ${id8}: remaining changes from ${p.before} to ${p.after}`}</Text>
        <Text>{`Category: ${form.category ? CATEGORY_LABEL[form.category] : ""}`}</Text>
        <Text>{`Reason: ${form.reason.trim()}`}</Text>
        <Text>{`Status after: ${STATUS_WORD[p.statusAfter]}`}</Text>
        <Text>{`Active batch after: ${p.activeAfter === null ? "none" : batchLabel(p.activeAfter)}`}</Text>
        {failures}
        <Button
          title={busy ? "Adjusting..." : "Confirm adjustment"}
          disabled={busy}
          onPress={onConfirm}
        />
        {form.unknown ? null : (
          <Button title="Edit" secondary disabled={busy} onPress={onEdit} />
        )}
        <Button title="Cancel" secondary disabled={busy} onPress={onCancel} />
      </View>
    );
  }

  return (
    <View testID={`adjust-form-${batch.id}`} style={styles.box}>
      {form.notice ? <Text style={ui.notice}>{form.notice}</Text> : null}
      <View style={styles.field}>
        <Text style={ui.label}>Category</Text>
        <View style={styles.row}>
          {CATEGORIES.map((c) => {
            const on = form.category === c;
            return (
              <Pressable
                key={c}
                accessibilityRole="radio"
                accessibilityLabel={CATEGORY_LABEL[c]}
                accessibilityState={{ selected: on }}
                onPress={() => onChange({ category: c, errors: [] })}
                style={[styles.radio, on && styles.radioOn]}
              >
                <Text style={on ? styles.radioOnText : styles.radioText}>
                  {CATEGORY_LABEL[c]}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {errors.category ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {errors.category}
          </Text>
        ) : null}
      </View>
      <View style={styles.field}>
        <Text style={ui.label}>Change (for example -2 or +5)</Text>
        <TextInput
          accessibilityLabel="Quantity change"
          value={form.change}
          onChangeText={(t) => onChange({ change: t, errors: [] })}
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          autoCorrect={false}
          style={ui.input}
        />
        {errors.change ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {errors.change}
          </Text>
        ) : null}
      </View>
      <View style={styles.field}>
        <Text style={ui.label}>Reason</Text>
        <TextInput
          accessibilityLabel="Reason"
          value={form.reason}
          onChangeText={(t) => onChange({ reason: t, errors: [] })}
          multiline
          maxLength={ADJUST_REASON_MAX}
          style={[ui.input, styles.reason]}
        />
        {errors.reason ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {errors.reason}
          </Text>
        ) : null}
      </View>
      {failures}
      <Button title="Review change" disabled={busy} onPress={onReview} />
      <Button title="Cancel" secondary disabled={busy} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  field: { gap: 4 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  radio: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  radioOn: { backgroundColor: "#222" },
  radioText: { color: "#222", fontSize: 16, fontWeight: "600" },
  radioOnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  reason: { minHeight: 96, paddingVertical: 8, textAlignVertical: "top" },
});
