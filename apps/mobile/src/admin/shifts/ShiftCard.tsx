import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { styles as ui } from "../../auth/ui";
import { shiftView, type ShiftView } from "./model";

/** A label and its value as two texts, so a value can be found on its own. */
export function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={ui.label}>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

/** The fields of one shift (list row and detail). A closed shift with a variance is marked in words. */
export function ShiftCard({
  data,
  testID,
  children,
}: {
  data: Record<string, unknown>;
  testID?: string;
  children?: ReactNode;
}) {
  const v: ShiftView = shiftView(data);
  return (
    <View
      testID={testID}
      style={[styles.card, !v.open && v.flagged && styles.flagged]}
    >
      <Text style={styles.cashier}>{v.cashier}</Text>
      <Field label="Opened" value={v.opened} />
      <Field label="Opening float" value={v.openingFloat} />
      {v.open ? (
        <Text style={ui.label}>Open</Text>
      ) : (
        <>
          <Field label="Closed" value={v.closed} />
          <Field label="Expected cash" value={v.expectedCash} />
          <Field label="Counted cash" value={v.countedCash} />
          <Field label="Variance" value={v.variance} />
          <Field label="Card total" value={v.cardTotal} />
          <Field label="Mobile Money total" value={v.mobileMoneyTotal} />
        </>
      )}
      {v.updatedAfterClose ? (
        <Text style={ui.label}>Updated after close</Text>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 2 },
  card: {
    gap: 6,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  flagged: {
    borderWidth: 3,
    borderColor: "#b00020",
    backgroundColor: "#fdecea",
  },
  cashier: { fontSize: 18, fontWeight: "700" },
});
