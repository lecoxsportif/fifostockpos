import { useRef, useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { AdminScreen } from "../AdminScreen";
import { ListState } from "./ListState";
import { parseShopping, shoppingPath } from "./lists";
import { shoppingText } from "./shareText";
import { useStockList } from "./useStockList";

/** `/admin/stock/shopping-list`: the rows of `admin_shopping_list`, and Share as text. */
export function ShoppingListScreen() {
  const list = useStockList(shoppingPath, parseShopping);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState(false);
  // A ref, not state: two presses in the same frame share once.
  const busy = useRef(false);
  const rowsRef = useRef(list.rows);
  rowsRef.current = list.rows;

  const share = async () => {
    if (busy.current || rowsRef.current.length === 0) return;
    busy.current = true;
    setSharing(true);
    setShareError(false);
    try {
      await Share.share({ message: shoppingText(rowsRef.current, new Date()) });
    } catch {
      setShareError(true);
    } finally {
      busy.current = false;
      setSharing(false);
    }
  };

  return (
    <AdminScreen title="Shopping list" onRefresh={list.reload}>
      <ListState list={list} empty="Nothing to buy">
        {shareError ? <Alert>Could not open the share sheet</Alert> : null}
        {list.rows.map((r) => (
          <View key={r.id} style={styles.row}>
            <Text style={styles.name}>{r.name}</Text>
            <Text style={styles.line}>{r.unit}</Text>
            <Text style={styles.buy}>{`Buy ${r.quantityNeeded}`}</Text>
            <Text style={styles.line}>
              {`Stock ${r.totalStock}, target ${r.targetStock}`}
            </Text>
          </View>
        ))}
        <Button
          title="Share"
          disabled={list.rows.length === 0 || sharing}
          onPress={() => void share()}
        />
      </ListState>
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    padding: 12,
    gap: 2,
  },
  name: { fontSize: 16, fontWeight: "600" },
  line: { fontSize: 16 },
  buy: { fontSize: 16, fontWeight: "700" },
});
