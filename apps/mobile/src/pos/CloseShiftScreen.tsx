import { Redirect, router } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useDataLayer } from "../auth/provider";
import { MSG } from "../auth/messages";
import { Alert, Button, Heading, styles } from "../auth/ui";
import { DifferentUserError, ValidationError } from "../db/errors";
import { formatGhs, parseGhs } from "../money/ghs";
import { RejectedCountNotice } from "./rejected";
import { useOpenShift, useShiftNotice } from "./shift";

const ALREADY_CLOSED = "shift is already closed";
const CLOCK =
  "The phone's clock is earlier than the start of the shift. Fix the date and time, then close the shift.";

/** Blind count: the cashier types what is in the drawer and never sees an expected amount. */
export function CloseShiftScreen() {
  const layer = useDataLayer();
  const shift = useOpenShift();
  const { setNotice } = useShiftNotice();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [counted, setCounted] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);

  // Also covers a shift closed by this screen: the replace and the redirect agree.
  if (shift.status === "none" || shift.status === "unavailable")
    return <Redirect href="/pos" />;
  if (shift.status === "loading")
    return (
      <View style={local.content}>
        <Text style={styles.sub}>Loading shift</Text>
      </View>
    );
  const shiftId = shift.shift.id;

  const next = () => {
    const parsed = parseGhs(text, "counted cash", { allowZero: true });
    if (!parsed.ok) setError(parsed.error);
    else setCounted(parsed.pesewas);
  };

  const confirm = async () => {
    if (guard.current || !layer || counted === null) return;
    guard.current = true;
    setBusy(true);
    setFailure(null);
    let closed = false;
    try {
      const offline = !layer.status().connected;
      try {
        await layer.shifts.close({ shiftId, countedCash: counted });
        closed = true;
        setNotice({ offline, shiftId });
      } catch (e) {
        if (
          e instanceof ValidationError &&
          e.issues.some((i) => i.message === ALREADY_CLOSED)
        ) {
          closed = true;
          setNotice({ offline, shiftId });
        } else throw e;
      }
    } catch (e) {
      setCounted(null);
      if (e instanceof DifferentUserError) setFailure(MSG.differentUser);
      else if (
        e instanceof ValidationError &&
        e.issues.some((i) => i.path[0] === "closedAt")
      )
        setFailure(CLOCK);
      else setFailure("Could not close the shift. Try again.");
    } finally {
      guard.current = false;
      setBusy(false);
    }
    if (closed) router.replace("/pos");
  };

  if (counted !== null) {
    return (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={local.content}
      >
        <View accessibilityViewIsModal style={local.content}>
          <Heading>Close shift</Heading>
          <RejectedCountNotice shiftId={shiftId} />
          <Text style={styles.sub}>
            {`You counted ${formatGhs(counted)}. After you close the shift you cannot change it.`}
          </Text>
          <Button
            title="Confirm and close shift"
            disabled={busy}
            onPress={confirm}
          />
          <Button
            title="Change amount"
            secondary
            disabled={busy}
            onPress={() => setCounted(null)}
          />
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Heading>Close shift</Heading>
      <RejectedCountNotice shiftId={shiftId} />
      <Text style={styles.sub}>
        Count the cash in the drawer and enter the amount.
      </Text>
      <Text style={styles.label}>Cash counted (GHS)</Text>
      <TextInput
        accessibilityLabel="Cash counted (GHS)"
        placeholder="0.00"
        keyboardType="decimal-pad"
        value={text}
        onChangeText={(value) => {
          setError(null);
          setFailure(null);
          setText(value);
        }}
        autoCorrect={false}
        style={styles.input}
      />
      {error ? <Alert>{error}</Alert> : null}
      {failure ? <Alert>{failure}</Alert> : null}
      <Button title="Continue" onPress={next} />
      <Button
        title="Cancel"
        secondary
        onPress={() => router.navigate("/pos")}
      />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 12, gap: 8 },
});
