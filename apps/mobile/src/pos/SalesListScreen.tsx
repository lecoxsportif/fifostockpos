import { Redirect, router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useDataLayer } from "../auth/provider";
import { Alert, Button, Heading, MIN_TOUCH, styles } from "../auth/ui";
import type { SaleListRow, SaleRejection } from "../db/data-layer";
import { formatDate } from "../intake/submissions/format";
import { formatGhs } from "../money/ghs";
import { RejectionText, useRejectedSales } from "./rejected";
import { useOpenShift } from "./shift";

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  mobile_money: "Mobile Money",
};
export const paymentLabel = (method: string) =>
  PAYMENT_LABELS[method] ?? method;

const NOT_AVAILABLE = "The till is not available. Sign out and sign in again.";

/** The sales of the open shift, newest first, live. */
export function SalesListScreen() {
  const layer = useDataLayer();
  const shift = useOpenShift();
  const shiftId = shift.status === "open" ? shift.shift.id : null;
  const [rows, setRows] = useState<SaleListRow[] | null>(null);
  const [broken, setBroken] = useState(false);
  const rejected = useRejectedSales(shiftId);

  useEffect(() => {
    if (!layer || !shiftId) return;
    setRows(null);
    setBroken(false);
    try {
      return layer.sales.watchForShift(
        shiftId,
        (next) => setRows(next),
        () => setBroken(true),
      );
    } catch {
      setBroken(true);
      return;
    }
  }, [layer, shiftId]);

  if (shift.status === "unavailable" || !layer || broken)
    return (
      <View style={local.content}>
        <Alert>{NOT_AVAILABLE}</Alert>
      </View>
    );
  if (shift.status === "loading")
    return (
      <View style={local.content}>
        <Text style={styles.sub}>Loading shift</Text>
      </View>
    );
  if (shift.status === "none") return <Redirect href="/pos" />;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Heading>Recent sales</Heading>
      <Button
        title="Back to items"
        secondary
        onPress={() => router.navigate("/pos")}
      />
      {rows === null ? (
        <Text style={styles.sub}>Loading sales</Text>
      ) : rows.length === 0 ? (
        <Text style={styles.sub}>No sales in this shift yet</Text>
      ) : (
        rows.map((row) => (
          <SaleRow
            key={row.id}
            row={row}
            rejection={rejected?.get(row.id) ?? null}
          />
        ))
      )}
    </ScrollView>
  );
}

function SaleRow({
  row,
  rejection,
}: {
  row: SaleListRow;
  rejection: SaleRejection | null;
}) {
  const time = formatDate(row.deviceTime);
  const total =
    row.totalPesewas === null
      ? "Total unavailable"
      : formatGhs(row.totalPesewas);
  const method = paymentLabel(row.paymentMethod);
  const lines = `${row.lineCount} ${row.lineCount === 1 ? "line" : "lines"}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Sale at ${time}, ${total}, ${method}, ${lines}`}
      onPress={() => router.navigate(`/pos/sales/${row.id}`)}
      style={[styles.button, local.row]}
    >
      <Text style={styles.sub}>{time}</Text>
      <Text style={styles.sub}>{total}</Text>
      <Text style={styles.label}>{method}</Text>
      <Text style={styles.label}>{lines}</Text>
      {rejection ? <RejectionText rejection={rejection} /> : null}
    </Pressable>
  );
}

const local = StyleSheet.create({
  content: { padding: 12, gap: 8 },
  row: {
    minHeight: MIN_TOUCH,
    alignItems: "flex-start",
    paddingVertical: 8,
    gap: 2,
  },
});
