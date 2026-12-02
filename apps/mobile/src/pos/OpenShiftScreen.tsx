import { useRef, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useDataLayer } from "../auth/provider";
import { MSG } from "../auth/messages";
import { Alert, Button, Heading, styles } from "../auth/ui";
import { DifferentUserError, ValidationError } from "../db/errors";
import { parseGhs } from "../money/ghs";
import { RejectedCountNotice } from "./rejected";
import { useShiftNotice } from "./shift";

const ALREADY_OPEN = "a shift is already open";

/** The gate: shown instead of the grid while no shift is open. */
export function OpenShiftScreen({ header }: { header: ReactNode }) {
  const layer = useDataLayer();
  const { notice, setNotice } = useShiftNotice();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);

  const open = async () => {
    if (guard.current || !layer) return;
    const parsed = parseGhs(text, "opening float", { allowZero: true });
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    guard.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await layer.shifts.open({ openingFloat: parsed.pesewas });
      setNotice(null);
    } catch (e) {
      if (
        e instanceof ValidationError &&
        e.issues.some((i) => i.message === ALREADY_OPEN)
      ) {
        // Another phone's shift just synced: the watch brings the grid.
      } else if (e instanceof DifferentUserError) setFailure(MSG.differentUser);
      else setFailure("Could not open the shift. Try again.");
    } finally {
      guard.current = false;
      setBusy(false);
    }
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      {header}
      {notice ? (
        <View style={local.notice}>
          <Text accessibilityLiveRegion="polite" style={styles.notice}>
            Shift closed
          </Text>
          {notice.offline ? (
            <Text accessibilityLiveRegion="polite" style={styles.sub}>
              Recorded, will be sent when online
            </Text>
          ) : null}
          <RejectedCountNotice shiftId={notice.shiftId} />
        </View>
      ) : null}
      <Heading>Open a shift</Heading>
      <Text style={styles.label}>Opening float (GHS)</Text>
      <TextInput
        accessibilityLabel="Opening float (GHS)"
        placeholder="0.00"
        keyboardType="decimal-pad"
        value={text}
        onChangeText={(next) => {
          setError(null);
          setFailure(null);
          setText(next);
        }}
        autoCorrect={false}
        style={styles.input}
      />
      {error ? <Alert>{error}</Alert> : null}
      <Text style={styles.sub}>
        Cash already in the drawer. Enter 0 if it is empty.
      </Text>
      {failure ? <Alert>{failure}</Alert> : null}
      <Button title="Open shift" disabled={busy} onPress={open} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 12, gap: 8 },
  notice: { gap: 4 },
});
