import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  hasErrors,
  validatePasswordChange,
  type PasswordFormErrors,
} from "./change-password";
import { MSG } from "./messages";
import { homeHref, useAuthService, useAuthState } from "./provider";
import { Alert, Button, Heading, styles as ui } from "./ui";

const NO_ERRORS: PasswordFormErrors = {
  current: null,
  next: null,
  repeat: null,
};

/** A password field that never shows its text. */
function SecureField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  error: string | null;
}) {
  return (
    <View style={local.field}>
      <Text style={ui.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        style={ui.input}
      />
      {error ? (
        <Text accessibilityRole="alert" style={ui.fieldError}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function goBack(home: string) {
  if (router.canGoBack()) router.back();
  else router.replace(home as never);
}

/**
 * `Change password` for Cashier, Buyer and Admin (#71): the same screen in each role group.
 * It needs a connection for the change itself only; the rest of the app is not touched, and
 * neither is local data or the upload queue.
 */
export function ChangePasswordScreen() {
  const service = useAuthService();
  const home = homeHref(useAuthState());
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<PasswordFormErrors>(NO_ERRORS);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const edit =
    (set: (t: string) => void, field: keyof PasswordFormErrors) =>
    (text: string) => {
      set(text);
      setErrors((e) => ({ ...e, [field]: null }));
      setFormError(null);
      setDone(false);
    };

  async function submit() {
    // A ref, not state: two presses in the same frame send one request.
    if (busyRef.current) return;
    setDone(false);
    setFormError(null);
    const found = validatePasswordChange(current, next, repeat);
    setErrors(found);
    if (hasErrors(found)) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await service.changePassword(current, next);
      if (!mounted.current) return;
      if (result.ok) {
        setCurrent("");
        setNext("");
        setRepeat("");
        setDone(true);
      } else if (result.wrongCurrent) {
        setCurrent("");
        setNext("");
        setRepeat("");
        setErrors({ ...NO_ERRORS, current: result.message });
      } else {
        setFormError(result.message);
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <ScrollView
      contentContainerStyle={local.content}
      keyboardShouldPersistTaps="handled"
    >
      <Heading>Change password</Heading>
      <View accessibilityLiveRegion="polite">
        {done ? <Text style={local.done}>{MSG.passwordChanged}</Text> : null}
      </View>
      {formError ? <Alert>{formError}</Alert> : null}
      <SecureField
        label="Current password"
        value={current}
        onChange={edit(setCurrent, "current")}
        error={errors.current}
      />
      <SecureField
        label="New password"
        value={next}
        onChange={edit(setNext, "next")}
        error={errors.next}
      />
      <SecureField
        label="Repeat new password"
        value={repeat}
        onChange={edit(setRepeat, "repeat")}
        error={errors.repeat}
      />
      <Button
        title="Change password"
        disabled={busy}
        onPress={() => void submit()}
      />
      <Button title="Back" secondary onPress={() => goBack(home)} />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { flexGrow: 1, padding: 24, gap: 12, justifyContent: "center" },
  field: { gap: 4 },
  done: { fontSize: 16, fontWeight: "600" },
});
