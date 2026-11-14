import { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { Item } from "../../db/data-layer";
import type { DataLayerPort } from "../../auth/types";
import { Button, Heading, styles } from "../../auth/ui";
import { formatGhs, parseGhs } from "../../money/ghs";
import { checkName, checkQuantity, checkUnit } from "./validate";

export type FormTarget =
  { kind: "known"; item: Item } | { kind: "new"; barcode: string };

export interface FormIds {
  submissionId: string;
  /** Only for a new item. */
  itemId: string | null;
}

export const SAVE_FAILED = "Could not save. Try again.";

function FieldError({ text }: { text: string | undefined }) {
  return text ? (
    <Text accessibilityRole="alert" style={styles.fieldError}>
      {text}
    </Text>
  ) : null;
}

type Errors = Partial<
  Record<"name" | "unit" | "quantity" | "unitCost", string>
>;

export function ItemForm({
  layer,
  target,
  ids,
  notice,
  onClash,
  onSaved,
  onScanAnother,
}: {
  layer: DataLayerPort;
  target: FormTarget;
  ids: FormIds;
  notice: string | null;
  /** A new-item barcode now belongs to an item that synced meanwhile. */
  onClash: (item: Item) => void;
  onSaved: () => void;
  onScanAnother: () => void;
}) {
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const [quantity, setQuantity] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const busy = useRef(false);

  const edit =
    (set: (v: string) => void, field: keyof Errors) => (v: string) => {
      set(v);
      setErrors((e) => ({ ...e, [field]: undefined }));
    };

  const cost = parseGhs(unitCost);

  const submit = async () => {
    if (busy.current) return;
    const next: Errors = {};
    let itemName = "";
    let itemUnit = "";
    if (target.kind === "new") {
      const n = checkName(name);
      if (n.ok) itemName = n.value;
      else next.name = n.error;
      const u = checkUnit(unit);
      if (u.ok) itemUnit = u.value;
      else next.unit = u.error;
    }
    const q = checkQuantity(quantity);
    if (!q.ok) next.quantity = q.error;
    const c = parseGhs(unitCost);
    if (!c.ok) next.unitCost = c.error;
    if (!q.ok || !c.ok || next.name || next.unit) {
      setErrors(next);
      return;
    }
    busy.current = true;
    setErrors({});
    setSaveFailed(false);
    setSaving(true);
    try {
      if (target.kind === "new") {
        // The barcode may have synced from another buyer since the form opened.
        const existing = await layer.items.findByBarcode(target.barcode);
        if (existing) {
          busy.current = false;
          setSaving(false);
          onClash(existing);
          return;
        }
        await layer.submissions.record({
          id: ids.submissionId,
          mode: "melchior",
          newItem: {
            id: ids.itemId as string,
            name: itemName,
            barcode: target.barcode,
            unit: itemUnit,
          },
          quantity: q.value,
          unitCost: c.pesewas,
        });
      } else {
        await layer.submissions.record({
          id: ids.submissionId,
          mode: "melchior",
          itemId: target.item.id,
          quantity: q.value,
          unitCost: c.pesewas,
        });
      }
      onSaved();
    } catch {
      busy.current = false;
      setSaving(false);
      setSaveFailed(true);
    }
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      {target.kind === "new" ? (
        <>
          <Heading>New item</Heading>
          <Text style={styles.sub}>{`Barcode: ${target.barcode}`}</Text>
        </>
      ) : (
        <>
          <Text style={styles.sub}>{`Item: ${target.item.name}`}</Text>
          <Text style={styles.sub}>{`Unit: ${target.item.unit}`}</Text>
          {target.item.barcode !== null ? (
            <Text style={styles.sub}>{`Barcode: ${target.item.barcode}`}</Text>
          ) : null}
        </>
      )}
      {notice ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {target.kind === "new" ? (
        <>
          <View style={local.field}>
            <Text style={styles.label}>Item name</Text>
            <TextInput
              accessibilityLabel="Item name"
              style={styles.input}
              value={name}
              onChangeText={edit(setName, "name")}
            />
            <FieldError text={errors.name} />
          </View>
          <View style={local.field}>
            <Text style={styles.label}>Unit</Text>
            <TextInput
              accessibilityLabel="Unit"
              placeholder="e.g. 400g tin"
              style={styles.input}
              value={unit}
              onChangeText={edit(setUnit, "unit")}
            />
            <FieldError text={errors.unit} />
          </View>
        </>
      ) : null}
      <View style={local.field}>
        <Text style={styles.label}>Quantity</Text>
        <TextInput
          accessibilityLabel="Quantity"
          keyboardType="number-pad"
          style={styles.input}
          value={quantity}
          onChangeText={edit(setQuantity, "quantity")}
        />
        <FieldError text={errors.quantity} />
      </View>
      <View style={local.field}>
        <Text style={styles.label}>Unit cost (GHS)</Text>
        <TextInput
          accessibilityLabel="Unit cost (GHS)"
          keyboardType="decimal-pad"
          style={styles.input}
          value={unitCost}
          onChangeText={edit(setUnitCost, "unitCost")}
        />
        {cost.ok ? (
          <Text
            style={styles.sub}
          >{`You entered ${formatGhs(cost.pesewas)}`}</Text>
        ) : null}
        <FieldError text={errors.unitCost} />
      </View>
      {saveFailed ? (
        <Text accessibilityRole="alert" style={styles.alert}>
          {SAVE_FAILED}
        </Text>
      ) : null}
      <Button
        title={saving ? "Saving..." : "Submit for approval"}
        disabled={saving}
        onPress={submit}
      />
      <Button title="Scan another" secondary onPress={onScanAnother} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 24, gap: 12, flexGrow: 1 },
  field: { gap: 4 },
});
