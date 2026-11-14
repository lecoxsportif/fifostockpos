import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";
import type { DataLayerPort } from "../../auth/types";
import { Button, MIN_TOUCH, styles } from "../../auth/ui";
import type { Item } from "../../db/data-layer";

const SHOWN = 50;

/**
 * Name search over the local items. Matching is a case-insensitive substring for
 * A to Z only (SQLite LIKE); accented letters such as e-acute are not folded.
 */
export function SearchStep({
  layer,
  onPick,
  onBack,
}: {
  layer: DataLayerPort;
  onPick: (item: Item) => void;
  onBack: () => void;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<Item[] | null>(null);
  const query = text.trim();
  const latest = useRef(0);

  useEffect(() => {
    const run = ++latest.current;
    if (query === "") {
      setResults(null);
      return;
    }
    layer.items
      .search(query, { activeOnly: true, limit: SHOWN + 1 })
      .then((rows) => {
        if (latest.current === run) setResults(rows);
      })
      .catch(() => {
        if (latest.current === run) setResults([]);
      });
  }, [layer, query]);

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Text style={styles.label}>Search items</Text>
      <TextInput
        accessibilityLabel="Search items"
        placeholder="Item name"
        autoFocus
        style={styles.input}
        value={text}
        onChangeText={setText}
      />
      {query === "" ? (
        <Text style={styles.sub}>Type part of the item name</Text>
      ) : null}
      {results !== null && results.length === 0 ? (
        <Text style={styles.sub}>{`No items match "${query}"`}</Text>
      ) : null}
      {results?.slice(0, SHOWN).map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="button"
          accessibilityLabel={`${item.name}, ${item.unit}`}
          onPress={() => onPick(item)}
          style={local.row}
        >
          <Text style={local.name}>{item.name}</Text>
          <Text style={styles.sub}>{item.unit}</Text>
        </Pressable>
      ))}
      {results !== null && results.length > SHOWN ? (
        <Text style={styles.sub}>
          Showing the first 50. Type more letters to narrow the list.
        </Text>
      ) : null}
      <Button title="Back" secondary onPress={onBack} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 24, gap: 12, flexGrow: 1 },
  row: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
    justifyContent: "center",
  },
  name: { fontSize: 18, fontWeight: "600" },
});
