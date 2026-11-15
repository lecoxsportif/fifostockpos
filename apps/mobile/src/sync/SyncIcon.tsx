import { StyleSheet, Text, View } from "react-native";

/**
 * Drawn with Views (no icon package, no font glyph). Hidden from screen readers: the
 * text next to it carries the meaning, and the shape differs so colour is not needed.
 */
export function SyncIcon({ kind }: { kind: "online" | "offline" | "warning" }) {
  const hidden = {
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants",
  } as const;
  if (kind === "warning") {
    return (
      <View testID="sync-icon-warning" {...hidden} style={styles.warning}>
        <Text style={styles.bang}>!</Text>
      </View>
    );
  }
  return (
    <View
      testID={kind === "online" ? "sync-icon-online" : "sync-icon-offline"}
      {...hidden}
      style={kind === "online" ? styles.online : styles.offline}
    />
  );
}

const SIZE = 14;
const styles = StyleSheet.create({
  online: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    backgroundColor: "#1b5e20",
  },
  offline: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 2,
    borderColor: "#222",
  },
  warning: {
    width: SIZE,
    height: SIZE,
    borderWidth: 2,
    borderColor: "#b00020",
    alignItems: "center",
    justifyContent: "center",
  },
  bang: { fontSize: 9, fontWeight: "700", color: "#b00020", lineHeight: 10 },
});
