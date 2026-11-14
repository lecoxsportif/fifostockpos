import { Pressable, StyleSheet, Text } from "react-native";
import { MIN_TOUCH } from "../auth/ui";
import type { SellableItem } from "../db/data-layer";
import { formatGhs } from "../money/ghs";

/** Unavailable: out of stock, or no price to charge. */
export function isUnavailable(item: SellableItem): boolean {
  return item.stockState === "out" || item.currentPrice === null;
}

export function ItemTile({
  item,
  onPress,
}: {
  item: SellableItem;
  onPress: () => void;
}) {
  const out = isUnavailable(item);
  const price =
    item.currentPrice === null ? null : formatGhs(item.currentPrice);
  const low = !out && item.stockState === "low";
  const label = out
    ? `${item.name}, ${item.unit}, out of stock`
    : `${item.name}, ${item.unit}, ${price}${low ? ", low stock" : ""}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: out }}
      disabled={out}
      onPress={onPress}
      style={[tile.box, out && tile.out]}
    >
      <Text numberOfLines={3} ellipsizeMode="tail" style={tile.name}>
        {item.name}
      </Text>
      <Text style={tile.unit}>{item.unit}</Text>
      {out ? null : <Text style={tile.price}>{price}</Text>}
      {out ? <Text style={tile.label}>Out</Text> : null}
      {low ? <Text style={tile.label}>Low</Text> : null}
    </Pressable>
  );
}

const tile = StyleSheet.create({
  box: {
    minHeight: 112,
    minWidth: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    padding: 10,
    gap: 4,
  },
  out: { opacity: 0.6, borderStyle: "dashed" },
  name: { fontSize: 20, fontWeight: "700" },
  unit: { fontSize: 16 },
  price: { fontSize: 22, fontWeight: "700" },
  label: { fontSize: 16, fontWeight: "700" },
});
