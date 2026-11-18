import { router } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";
import { MIN_TOUCH } from "../../auth/ui";
import { AdminScreen } from "../AdminScreen";
import { ListState } from "./ListState";
import { alertsPath, parseAlerts } from "./lists";
import { useStockList } from "./useStockList";

/** `/admin/stock/alerts`: what `admin_low_stock` returns, as it returns it. */
export function AlertsScreen() {
  const list = useStockList(alertsPath, parseAlerts);
  return (
    <AdminScreen title="Low stock alerts" onRefresh={list.reload}>
      <ListState list={list} empty="No items are running low">
        {list.rows.map((r) => (
          <Pressable
            key={r.id}
            accessibilityRole="link"
            accessibilityLabel={r.name}
            onPress={() => router.push(`/admin/stock/${r.id}` as never)}
            style={styles.row}
          >
            <Text style={styles.name}>{r.name}</Text>
            <Text style={styles.line}>{r.unit}</Text>
            <Text style={styles.line}>
              {r.totalStock === 0 ? "Out of stock" : `Stock ${r.totalStock}`}
            </Text>
            <Text
              style={styles.line}
            >{`Reorder at ${r.reorderThreshold}`}</Text>
          </Pressable>
        ))}
      </ListState>
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    padding: 12,
    gap: 2,
    justifyContent: "center",
  },
  name: { fontSize: 16, fontWeight: "600" },
  line: { fontSize: 16 },
});
