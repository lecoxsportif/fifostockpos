import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { MIN_TOUCH } from "../../auth/ui";
import { formatGhs } from "../../money/ghs";
import { formatDateTime } from "../approvals/format";
import { CATEGORY_LABEL } from "./change";
import { STATUS_WORD } from "./AdjustForm";
import { batchLabel, type Adjustment, type Batch } from "./rows";

export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function History({ items }: { items: Adjustment[] }) {
  return (
    <View style={styles.history}>
      <Text style={styles.sub}>Adjustments</Text>
      {items.length === 0 ? <Text>No adjustments yet</Text> : null}
      {items.map((a) => (
        <View key={a.id} style={styles.entry}>
          <Text>{`${signed(a.quantityChange)} ${CATEGORY_LABEL[a.category]}`}</Text>
          <Text>{`Admin ${a.adjustedBy.slice(0, 8)}, ${formatDateTime(a.createdAt)}`}</Text>
          <Text>{`Reason: ${a.reason}`}</Text>
        </View>
      ))}
    </View>
  );
}

/** One batch: the card, the open form (children) and the history. */
export function BatchCard({
  batch,
  disabled,
  onAdjust,
  children,
}: {
  batch: Batch;
  /** A request is running: no form can be opened. */
  disabled: boolean;
  onAdjust: () => void;
  children?: ReactNode;
}) {
  const id8 = batchLabel(batch.id);
  return (
    <View testID={`batch-${batch.id}`} style={styles.card}>
      <Text style={styles.title}>{`Batch ${id8}`}</Text>
      <Text>{`Status: ${STATUS_WORD[batch.status]}`}</Text>
      <Text>
        {batch.approvedAt === null
          ? "Not approved yet"
          : `Approved ${formatDateTime(batch.approvedAt)}`}
      </Text>
      <Text>{`Cost: ${formatGhs(batch.costPrice)}`}</Text>
      <Text>{`Selling price: ${formatGhs(batch.sellingPrice)}`}</Text>
      <Text>{`Purchased: ${batch.quantityPurchased}`}</Text>
      <Text>{`Remaining: ${batch.quantityRemaining}`}</Text>
      {batch.approvedAt === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Adjust stock for batch ${id8}`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onAdjust}
          style={[styles.button, disabled && styles.disabled]}
        >
          <Text style={styles.buttonText}>Adjust stock</Text>
        </Pressable>
      )}
      {children}
      <History items={batch.adjustments} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 4,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  title: { fontSize: 18, fontWeight: "700" },
  sub: { fontSize: 14, fontWeight: "700" },
  history: { gap: 4, marginTop: 8 },
  entry: { gap: 2, paddingVertical: 4 },
  button: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    marginTop: 8,
  },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#222", fontSize: 16, fontWeight: "600" },
});
