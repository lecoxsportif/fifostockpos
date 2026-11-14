import { makolaUnitCost } from "@fifostockpos/shared";
import {
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Button, Heading, styles } from "../../auth/ui";
import type { Item } from "../../db/data-layer";
import { formatGhs, parseGhs } from "../../money/ghs";
import { checkQuantity } from "../melchior/validate";

export type FormErrors = Partial<Record<"item" | "quantity" | "total", string>>;

export const SAVE_FAILED = "Could not save. Try again.";
export const ZERO_UNIT_COST =
  "The unit cost rounds to GHS 0.00. Check the quantity and the total paid.";

function FieldError({ text }: { text: string | undefined }) {
  return text ? (
    <Text accessibilityRole="alert" style={styles.fieldError}>
      {text}
    </Text>
  ) : null;
}

/** The live unit cost line, or null while either field is blank or invalid. */
export function unitCostLine(
  quantity: string,
  total: string,
): { line: string; zero: boolean } | null {
  const q = checkQuantity(quantity);
  const t = parseGhs(total, "total paid");
  if (!q.ok || !t.ok) return null;
  const unit = makolaUnitCost(t.pesewas, q.value);
  return { line: `Unit cost: ${formatGhs(unit)}`, zero: unit === 0 };
}

export function MakolaForm({
  photoUri,
  hasGps,
  item,
  quantity,
  total,
  errors,
  alert,
  saving,
  onQuantity,
  onTotal,
  onRetake,
  onChooseItem,
  onSubmit,
  onCancel,
}: {
  photoUri: string;
  hasGps: boolean;
  item: Item | null;
  quantity: string;
  total: string;
  errors: FormErrors;
  /** Save failed, item no longer active, and so on. */
  alert: string | null;
  saving: boolean;
  onQuantity: (v: string) => void;
  onTotal: (v: string) => void;
  onRetake: () => void;
  onChooseItem: () => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const entered = parseGhs(total, "total paid");
  const unit = unitCostLine(quantity, total);
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Heading>Makola</Heading>
      <Image
        accessible
        source={{ uri: photoUri }}
        accessibilityRole="image"
        accessibilityLabel="Photo taken"
        resizeMode="cover"
        style={local.photo}
      />
      <Text style={styles.sub}>
        {hasGps
          ? "Location saved"
          : "Location not available. You can still use this photo."}
      </Text>
      <Button title="Retake photo" secondary onPress={onRetake} />
      {item ? (
        <>
          <Text style={styles.sub}>{`Item: ${item.name}`}</Text>
          <Text style={styles.sub}>{`Unit: ${item.unit}`}</Text>
        </>
      ) : null}
      <Button
        title={item ? "Change item" : "Choose item"}
        secondary
        onPress={onChooseItem}
      />
      <FieldError text={errors.item} />
      <View style={local.field}>
        <Text style={styles.label}>Quantity</Text>
        <TextInput
          accessibilityLabel="Quantity"
          keyboardType="number-pad"
          style={styles.input}
          value={quantity}
          onChangeText={onQuantity}
        />
        <FieldError text={errors.quantity} />
      </View>
      <View style={local.field}>
        <Text style={styles.label}>Total paid (GHS)</Text>
        <TextInput
          accessibilityLabel="Total paid (GHS)"
          keyboardType="decimal-pad"
          style={styles.input}
          value={total}
          onChangeText={onTotal}
        />
        {entered.ok ? (
          <Text style={styles.sub}>
            {`You entered ${formatGhs(entered.pesewas)}`}
          </Text>
        ) : null}
        {unit ? <Text style={styles.sub}>{unit.line}</Text> : null}
        {unit?.zero ? (
          <Text style={styles.notice}>{ZERO_UNIT_COST}</Text>
        ) : null}
        <FieldError text={errors.total} />
      </View>
      {alert ? (
        <Text accessibilityRole="alert" style={styles.alert}>
          {alert}
        </Text>
      ) : null}
      <Button
        title={saving ? "Saving..." : "Submit for approval"}
        disabled={saving}
        onPress={onSubmit}
      />
      <Button title="Cancel" secondary onPress={onCancel} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 24, gap: 12, flexGrow: 1 },
  field: { gap: 4 },
  photo: {
    width: "100%",
    height: 200,
    borderRadius: 6,
    backgroundColor: "#ddd",
  },
});
