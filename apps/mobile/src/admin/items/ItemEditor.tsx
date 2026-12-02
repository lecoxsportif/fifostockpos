import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, styles as ui } from "../../auth/ui";
import { BarcodeScanner } from "../../components/BarcodeScanner";
import { uuidV4 } from "../../components/LiveCamera/uuid";
import { getAdminApi } from "../../runtime";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { failureDetail, GENERIC, mapItemError } from "./errors";
import { setFlash } from "./flash";
import { barcodeLookupPath, idLookupPath, patchPath, stockPath } from "./paths";
import { parseLookup, parseStoredItem } from "./rows";
import { sumStock } from "./stock";
import {
  buildCreateBody,
  buildPatchBody,
  EMPTY_VALUES,
  passesItemSchema,
  validateForm,
  valuesOf,
  type FieldName,
  type FormValues,
  type Parsed,
  type StoredItem,
} from "./validate";

const FORMATS = ["ean-13", "ean-8", "upc-a", "upc-e", "code-128"] as const;
const PREFER = { Prefer: "return=representation" };

type Busy = "save" | "check" | "deactivate" | "reactivate" | null;

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace("/admin/items" as never);
}

function goToList(message: string) {
  setFlash(message);
  router.dismissTo("/admin/items" as never);
}

/**
 * The create and the edit form. All typed text, the scanner and the pending answers live in
 * this component, above `AdminScreen`, so the offline view and the scanner do not lose them.
 */
export function ItemEditor({
  initial,
  onMissing,
}: {
  /** The stored item (edit), or undefined (create). */
  initial?: StoredItem;
  /** The server has no such item any more. */
  onMissing?: () => void;
}) {
  const { reportError } = useAdminConnection();
  const [stored, setStored] = useState<StoredItem | undefined>(initial);
  const [id] = useState(() => initial?.id ?? uuidV4());
  const [values, setValues] = useState<FormValues>(
    initial ? valuesOf(initial) : EMPTY_VALUES,
  );
  const [submitted, setSubmitted] = useState(false);
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const editing = initial !== undefined;
  const validation = validateForm(values, stored);
  const errors = submitted && !validation.ok ? validation.errors : {};
  const fieldError = (f: FieldName) =>
    f === "barcode" ? (barcodeError ?? errors.barcode) : errors[f];

  const set = (field: FieldName, text: string) => {
    setValues((v) => ({ ...v, [field]: text }));
    if (field === "barcode") setBarcodeError(null);
    setNotice(null);
  };

  const begin = (what: Exclude<Busy, null>) => {
    // A ref, not state: two presses in the same frame send one request.
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(what);
    return true;
  };
  const end = () => {
    busyRef.current = false;
    if (mounted.current) setBusy(null);
  };

  const connectionCheck = (e: unknown) => {
    if (mapItemError(e, false).connection) reportRef.current(e);
  };

  // ---- save ---------------------------------------------------------------

  async function lookupDuplicate(parsed: Parsed): Promise<boolean> {
    // Returns true when the save turned out to have landed (go to the list).
    const api = getAdminApi();
    if (parsed.barcode === "") {
      if (editing) {
        setFormError(GENERIC);
        return false;
      }
      try {
        const res = await api.request("GET", idLookupPath(id));
        const row = parseLookup(await res.text());
        if (row && row.id === id) return true;
      } catch (e) {
        connectionCheck(e);
      }
      if (mounted.current) setFormError(GENERIC);
      return false;
    }
    let name: string | null = null;
    try {
      const res = await api.request("GET", barcodeLookupPath(parsed.barcode));
      const row = parseLookup(await res.text());
      if (row && row.id === id && !editing) return true;
      if (row && row.id !== id) name = row.name;
    } catch (e) {
      connectionCheck(e);
    }
    if (mounted.current)
      setBarcodeError(
        `Barcode already used by ${name === null ? "another item" : name}`,
      );
    return false;
  }

  async function save() {
    if (busyRef.current) return;
    setSubmitted(true);
    setFormError(null);
    setNotice(null);
    setBarcodeError(null);
    const v = validateForm(values, stored);
    if (!v.ok) return;
    const parsed = v.parsed;
    if (!passesItemSchema(id, parsed, stored?.active ?? true, stored)) {
      setFormError("Check the form and try again");
      return;
    }
    let body: Record<string, unknown>;
    if (stored) {
      body = buildPatchBody(stored, parsed);
      if (Object.keys(body).length === 0) {
        setNotice("No changes to save");
        return;
      }
    } else {
      body = buildCreateBody(id, parsed);
    }
    if (!begin("save")) return;
    try {
      const res = await getAdminApi().request(
        stored ? "PATCH" : "POST",
        stored ? patchPath(id) : "items",
        { headers: PREFER, body },
      );
      const row = parseStoredItem(await res.text());
      if (row === null) {
        if (stored) {
          onMissing?.();
          return;
        }
        throw new Error("empty answer to a create");
      }
      if (!mounted.current) return;
      goToList(`${stored ? "Saved" : "Created"} ${parsed.name}`);
    } catch (e) {
      if (!mounted.current) return;
      const mapped = mapItemError(e, true);
      if (mapped.connection) reportRef.current(e);
      if (mapped.duplicate) {
        const landed = await lookupDuplicate(parsed);
        if (landed && mounted.current) goToList(`Created ${parsed.name}`);
      } else {
        setFormError(mapped.message);
      }
    } finally {
      end();
    }
  }

  // ---- deactivate and reactivate -----------------------------------------

  /** Runs with the busy slot taken. */
  async function setActive(active: boolean) {
    if (!stored) return;
    try {
      const res = await getAdminApi().request("PATCH", patchPath(id), {
        headers: PREFER,
        body: { active },
      });
      const row = parseStoredItem(await res.text());
      if (!mounted.current) return;
      if (row === null) {
        onMissing?.();
        return;
      }
      setStored({ ...stored, active });
      setConfirm(null);
      setResult(`${active ? "Reactivated" : "Deactivated"} ${stored.name}`);
    } catch (e) {
      if (!mounted.current) return;
      connectionCheck(e);
      setConfirm(null);
      setActionError([mapItemError(e, false).message]);
    } finally {
      end();
    }
  }

  async function deactivate() {
    if (!stored || !begin("check")) return;
    setActionError(null);
    setResult(null);
    setNotice(null);
    let sum: number;
    try {
      const res = await getAdminApi().request("GET", stockPath(id));
      sum = sumStock(await res.text());
    } catch (e) {
      if (!mounted.current) return;
      connectionCheck(e);
      const extra = failureDetail(e);
      setActionError([
        "Could not check the stock. Nothing was changed. Try again.",
        ...(extra ? [extra] : []),
      ]);
      end();
      return;
    }
    if (!mounted.current) return;
    if (sum > 0) {
      setConfirm(sum);
      end();
      return;
    }
    setBusy("deactivate");
    await setActive(false);
  }

  async function confirmDeactivate() {
    if (!begin("deactivate")) return;
    setActionError(null);
    await setActive(false);
  }

  async function reactivate() {
    if (!begin("reactivate")) return;
    setActionError(null);
    setResult(null);
    setNotice(null);
    await setActive(true);
  }

  // ---- render --------------------------------------------------------------

  if (scanning)
    return (
      <BarcodeScanner
        formats={[...FORMATS]}
        onScan={(r) => {
          set("barcode", r.value);
          setScanning(false);
        }}
        onClose={() => setScanning(false)}
      />
    );

  const idle = busy === null;
  const field = (
    name: FieldName,
    label: string,
    extra: {
      hint?: string;
      numeric?: boolean;
      barcode?: boolean;
    } = {},
  ) => (
    <View style={styles.field}>
      <Text style={ui.label}>{label}</Text>
      {extra.hint ? <Text style={styles.hint}>{extra.hint}</Text> : null}
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={extra.hint}
        value={values[name]}
        onChangeText={(t) => set(name, t)}
        keyboardType={extra.numeric ? "number-pad" : "default"}
        autoCapitalize={extra.barcode ? "none" : "sentences"}
        autoCorrect={!extra.barcode && !extra.numeric}
        style={ui.input}
      />
      {fieldError(name) ? (
        <Text accessibilityRole="alert" style={ui.fieldError}>
          {fieldError(name)}
        </Text>
      ) : null}
    </View>
  );

  return (
    <AdminScreen title={editing ? "Edit item" : "New item"}>
      {stored && !stored.active ? (
        <Text style={styles.tag}>Inactive</Text>
      ) : null}
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {result === null ? null : (
          <Text style={styles.resultText}>{result}</Text>
        )}
        {notice === null ? null : <Text style={ui.notice}>{notice}</Text>}
      </View>
      {field("name", "Name")}
      {field("unit", "Unit", { hint: "for example 400g tin" })}
      {field("barcode", "Barcode (optional)", { barcode: true })}
      {field("reorderThreshold", "Reorder threshold", { numeric: true })}
      {field("targetStock", "Target stock", { numeric: true })}
      {formError ? <Alert>{formError}</Alert> : null}
      <Button
        title="Scan barcode"
        secondary
        disabled={!idle}
        onPress={() => setScanning(true)}
      />
      <Button
        title={
          busy === "save" ? "Saving..." : editing ? "Save changes" : "Save item"
        }
        disabled={!idle}
        onPress={() => void save()}
      />
      <Button title="Cancel" secondary disabled={!idle} onPress={leave} />
      {stored ? (
        <View style={styles.gap}>
          <Button
            title="Stock and batches"
            secondary
            disabled={!idle}
            onPress={() => router.push(`/admin/stock/${stored.id}` as never)}
          />
          {actionError
            ? actionError.map((m) => <Alert key={m}>{m}</Alert>)
            : null}
          {confirm !== null ? (
            <View testID="confirm-deactivate" style={styles.confirm}>
              <Text style={styles.resultText}>
                {`${stored.name} still has ${confirm} in stock. Cashiers will no longer see it and buyers cannot order it. Deactivate anyway?`}
              </Text>
              <Button
                title={busy === "deactivate" ? "Deactivating..." : "Deactivate"}
                disabled={!idle}
                onPress={() => void confirmDeactivate()}
              />
              <Button
                title="Cancel"
                secondary
                disabled={!idle}
                onPress={() => setConfirm(null)}
              />
            </View>
          ) : stored.active ? (
            <Button
              title={
                busy === "check"
                  ? "Checking stock..."
                  : busy === "deactivate"
                    ? "Deactivating..."
                    : "Deactivate"
              }
              secondary
              disabled={!idle}
              onPress={() => void deactivate()}
            />
          ) : (
            <Button
              title={busy === "reactivate" ? "Reactivating..." : "Reactivate"}
              secondary
              disabled={!idle}
              onPress={() => void reactivate()}
            />
          )}
        </View>
      ) : null}
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  field: { gap: 4 },
  hint: { fontSize: 14, color: "#555" },
  tag: {
    alignSelf: "flex-start",
    fontSize: 13,
    fontWeight: "700",
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 4,
    paddingHorizontal: 6,
  },
  resultText: { fontSize: 16, fontWeight: "600" },
  confirm: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
});
