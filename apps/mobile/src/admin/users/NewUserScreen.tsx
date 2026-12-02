import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, styles as ui } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { mapUserError } from "./errors";
import {
  ROLES,
  ROLE_LABEL,
  roleText,
  validateEmail,
  validateName,
  validatePassword,
  validateRole,
  type UserRole,
} from "./model";
import { PasswordField } from "./PasswordField";

/** `/admin/users/new`. All typed text lives here, above `AdminScreen`, so the offline view keeps it. */
export function NewUserScreen() {
  const { reportError } = useAdminConnection();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [emailTaken, setEmailTaken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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

  const emailError = emailTaken
    ? "A user with this email already exists"
    : submitted
      ? validateEmail(email)
      : null;
  const nameError = submitted ? validateName(name) : null;
  const passwordError = submitted ? validatePassword(password) : null;
  const roleError = submitted ? validateRole(role) : null;

  async function create() {
    // A ref, not state: two presses in the same frame send one request.
    if (busyRef.current) return;
    setSubmitted(true);
    setFormError(null);
    setCreated(null);
    if (
      validateEmail(email) ||
      validateName(name) ||
      validatePassword(password) ||
      validateRole(role)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    const sent = email.trim();
    const sentName = name.trim();
    try {
      const res = await getAdminApi().invokeFunction("admin-users", {
        action: "create",
        email: sent,
        password,
        role,
        ...(sentName === "" ? {} : { display_name: sentName }),
      });
      let made: { email?: unknown; role?: unknown } = {};
      try {
        made = JSON.parse(await res.text());
      } catch {
        // The user exists; the message falls back to what was typed.
      }
      if (!mounted.current) return;
      const madeRole = typeof made.role === "string" ? made.role : role;
      setCreated(
        `User created: ${typeof made.email === "string" ? made.email : sent.toLowerCase()}, ${roleText(madeRole as UserRole)}`,
      );
      setPassword("");
      setName("");
      setSubmitted(false);
      setEmailTaken(false);
    } catch (e) {
      if (!mounted.current) return;
      const mapped = mapUserError(e);
      if (mapped.connection) reportRef.current(e);
      if (mapped.duplicate) setEmailTaken(true);
      else setFormError(mapped.message);
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <AdminScreen title="New user">
      {formError ? <Alert>{formError}</Alert> : null}
      <View accessibilityLiveRegion="polite">
        {created ? <Text style={styles.result}>{created}</Text> : null}
      </View>
      <View style={styles.field}>
        <Text style={ui.label}>Email</Text>
        <TextInput
          accessibilityLabel="Email"
          value={email}
          onChangeText={(t) => {
            setEmail(t);
            setEmailTaken(false);
            setCreated(null);
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          style={ui.input}
        />
        {emailError ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {emailError}
          </Text>
        ) : null}
      </View>
      <View style={styles.field}>
        <Text style={ui.label}>Name (optional)</Text>
        <TextInput
          accessibilityLabel="Name (optional)"
          value={name}
          onChangeText={(t) => {
            setName(t);
            setCreated(null);
          }}
          autoCorrect={false}
          style={ui.input}
        />
        {nameError ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {nameError}
          </Text>
        ) : null}
      </View>
      <PasswordField
        label="Temporary password"
        value={password}
        onChange={(t) => {
          setPassword(t);
          setCreated(null);
        }}
        error={passwordError}
      />
      <View style={styles.field}>
        <Text style={ui.label}>Role</Text>
        {ROLES.map((r) => (
          <Button
            key={r}
            title={role === r ? `${ROLE_LABEL[r]} (chosen)` : ROLE_LABEL[r]}
            secondary={role !== r}
            onPress={() => {
              setRole(r);
              setCreated(null);
            }}
          />
        ))}
        {roleError ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {roleError}
          </Text>
        ) : null}
      </View>
      <Button
        title={busy ? "Creating..." : "Create"}
        disabled={busy}
        onPress={() => void create()}
      />
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  field: { gap: 4 },
  result: { fontSize: 16, fontWeight: "600" },
});
