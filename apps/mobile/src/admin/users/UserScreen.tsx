import { useLocalSearchParams } from "expo-router";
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
  validateName,
  validatePassword,
  type AdminUser,
  type UserRole,
} from "./model";
import { PasswordField } from "./PasswordField";
import { useUserList } from "./UsersScreen";

/** What the Admin is about to confirm. */
type Pending =
  | { kind: "role"; role: UserRole }
  | { kind: "reset"; password: string }
  | { kind: "deactivate" }
  | { kind: "reactivate" };

type Mode = "idle" | "choose-role" | "reset-form";

/** `/admin/users/<id>`. The user comes from the same `list` call as the list screen. */
export function UserScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { status } = useAdminConnection();
  const { data, loading, failed, load } = useUserList();
  const statusRef = useRef(status);

  useEffect(() => {
    void load();
  }, [load]);

  // The connection came back while the load had failed: load again.
  useEffect(() => {
    const before = statusRef.current;
    statusRef.current = status;
    if (before === "offline" && status === "online" && failed) void load();
  }, [status, failed, load]);

  const found = data?.users.find((u) => u.id === id);
  if (data && found)
    return <UserActions key={found.id} initial={found} self={data.self} />;
  return (
    <AdminScreen title="User">
      {loading ? <Text>Loading...</Text> : null}
      {data && !found ? <Text>This user no longer exists</Text> : null}
      {failed ? (
        <View style={styles.gap}>
          <Alert>Could not load the user</Alert>
          <Button title="Try again" onPress={() => void load()} />
        </View>
      ) : null}
    </AdminScreen>
  );
}

function UserActions({ initial, self }: { initial: AdminUser; self: string }) {
  const { reportError } = useAdminConnection();
  const [user, setUser] = useState<AdminUser>(initial);
  const [mode, setMode] = useState<Mode>("idle");
  const [password, setPassword] = useState("");
  const [nameDraft, setNameDraft] = useState(initial.display_name ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingName, setSavingName] = useState(false);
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

  const isSelf = user.id === self;

  const body = (p: Pending): Record<string, unknown> => {
    switch (p.kind) {
      case "role":
        return { action: "set_role", id: user.id, role: p.role };
      case "reset":
        return {
          action: "reset_password",
          id: user.id,
          password: p.password,
        };
      case "deactivate":
        return { action: "set_active", id: user.id, active: false };
      case "reactivate":
        return { action: "set_active", id: user.id, active: true };
    }
  };

  const success = (p: Pending): string => {
    switch (p.kind) {
      case "role":
        return `Role changed to ${ROLE_LABEL[p.role]}`;
      case "reset":
        return "Password reset";
      case "deactivate":
        return "Deactivated";
      case "reactivate":
        return "Reactivated";
    }
  };

  const confirmText = (p: Pending): string => {
    switch (p.kind) {
      case "role":
        return `Change ${user.email} to ${ROLE_LABEL[p.role]}? Their access changes at once.`;
      case "reset":
        return `Reset the password of ${user.email}? The old password stops working.`;
      case "deactivate":
        return `Deactivate ${user.email}? They will not be able to read data or sync.`;
      case "reactivate":
        return `Reactivate ${user.email}? They will be able to read data and sync again.`;
    }
  };

  async function confirm() {
    // A ref, not state: two presses in the same frame send one request.
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    const sent = pending;
    try {
      const res = await getAdminApi().invokeFunction("admin-users", body(sent));
      let answer: { role?: unknown; active?: unknown } = {};
      try {
        answer = JSON.parse(await res.text());
      } catch {
        // The change was made; keep what is shown.
      }
      if (!mounted.current) return;
      setUser((u) => ({
        ...u,
        role:
          sent.kind === "role"
            ? sent.role
            : typeof answer.role === "string"
              ? (answer.role as UserRole)
              : u.role,
        active:
          sent.kind === "deactivate"
            ? false
            : sent.kind === "reactivate"
              ? true
              : u.active,
      }));
      setResult(success(sent));
      setPending(null);
      setMode("idle");
      // The password is cleared after the answer.
      if (sent.kind === "reset") {
        setPassword("");
        setSubmitted(false);
      }
    } catch (e) {
      if (!mounted.current) return;
      const mapped = mapUserError(e);
      if (mapped.connection) {
        // Offline or timeout: the screen stays exactly as it was (pending
        // confirmation, role choice, typed password); only the connection is told.
        reportRef.current(e);
        return;
      }
      setError(mapped.message);
      setPending(null);
      setMode("idle");
      if (sent.kind === "reset") {
        setPassword("");
        setSubmitted(false);
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  /** Sets, changes or clears the name. On a failure the field keeps what was typed. */
  async function saveName() {
    if (busyRef.current) return;
    setResult(null);
    setError(null);
    const invalid = validateName(nameDraft);
    setNameError(invalid);
    if (invalid) return;
    const sent = nameDraft.trim();
    busyRef.current = true;
    setBusy(true);
    setSavingName(true);
    try {
      const res = await getAdminApi().invokeFunction("admin-users", {
        action: "set_display_name",
        id: user.id,
        display_name: sent === "" ? null : sent,
      });
      let answer: { display_name?: unknown } = {};
      try {
        answer = JSON.parse(await res.text());
      } catch {
        // The change was made; show what was sent.
      }
      if (!mounted.current) return;
      const saved =
        typeof answer.display_name === "string"
          ? answer.display_name
          : answer.display_name === null || sent === ""
            ? null
            : sent;
      setUser((u) => ({ ...u, display_name: saved }));
      setNameDraft(saved ?? "");
      setResult(saved === null ? "Name removed" : "Name saved");
    } catch (e) {
      if (!mounted.current) return;
      const mapped = mapUserError(e);
      if (mapped.connection) reportRef.current(e);
      else setError(mapped.message);
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
        setSavingName(false);
      }
    }
  }

  const cancel = () => {
    if (busyRef.current) return;
    setPending(null);
  };

  const clearMessages = () => {
    setResult(null);
    setError(null);
  };

  const startReview = () => {
    setSubmitted(true);
    if (validatePassword(password)) return;
    setPending({ kind: "reset", password });
  };

  const passwordError = submitted ? validatePassword(password) : null;
  const otherRoles = ROLES.filter((r) => r !== user.role);

  return (
    <AdminScreen title="User">
      <View style={styles.gap}>
        {user.display_name ? (
          <Text style={styles.email}>{user.display_name}</Text>
        ) : null}
        <Text style={user.display_name ? undefined : styles.email}>
          {user.email}
        </Text>
        <Text>{`${roleText(user.role)} - ${user.active ? "Active" : "Inactive"}`}</Text>
        {isSelf ? <Text style={styles.you}>You</Text> : null}
      </View>
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {result ? <Text style={styles.result}>{result}</Text> : null}
        {error ? <Alert>{error}</Alert> : null}
      </View>

      <View style={styles.gap}>
        <Text style={ui.label}>Name</Text>
        <TextInput
          accessibilityLabel="Name"
          value={nameDraft}
          onChangeText={(t) => {
            setNameDraft(t);
            setNameError(null);
          }}
          editable={!busy}
          autoCorrect={false}
          style={ui.input}
        />
        {nameError ? (
          <Text accessibilityRole="alert" style={ui.fieldError}>
            {nameError}
          </Text>
        ) : null}
        <Button
          title={savingName ? "Saving..." : "Save name"}
          secondary
          disabled={busy}
          onPress={() => void saveName()}
        />
      </View>

      {pending ? (
        <View testID="confirm" style={styles.confirm}>
          <Text style={styles.result}>{confirmText(pending)}</Text>
          <Button
            title={busy ? "Working..." : "Confirm"}
            disabled={busy}
            onPress={() => void confirm()}
          />
          <Button title="Cancel" secondary disabled={busy} onPress={cancel} />
        </View>
      ) : (
        <View style={styles.gap}>
          {isSelf ? (
            <Text>You cannot change your own role or deactivate yourself.</Text>
          ) : (
            <Button
              title="Change role"
              secondary
              onPress={() => {
                clearMessages();
                setMode(mode === "choose-role" ? "idle" : "choose-role");
              }}
            />
          )}
          {mode === "choose-role" && !isSelf ? (
            <View style={styles.gap}>
              {otherRoles.map((r) => (
                <Button
                  key={r}
                  title={`Make ${ROLE_LABEL[r]}`}
                  secondary
                  onPress={() => setPending({ kind: "role", role: r })}
                />
              ))}
            </View>
          ) : null}
          <Button
            title="Reset password"
            secondary
            onPress={() => {
              clearMessages();
              setMode(mode === "reset-form" ? "idle" : "reset-form");
            }}
          />
          {mode === "reset-form" ? (
            <View style={styles.gap}>
              <PasswordField
                label="New temporary password"
                value={password}
                onChange={setPassword}
                error={passwordError}
              />
              <Button title="Continue" onPress={startReview} />
            </View>
          ) : null}
          {isSelf ? null : user.active ? (
            <Button
              title="Deactivate"
              secondary
              onPress={() => {
                clearMessages();
                setPending({ kind: "deactivate" });
              }}
            />
          ) : (
            <Button
              title="Reactivate"
              secondary
              onPress={() => {
                clearMessages();
                setPending({ kind: "reactivate" });
              }}
            />
          )}
        </View>
      )}
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  email: { fontSize: 18, fontWeight: "700" },
  you: { fontSize: 13, fontWeight: "700" },
  result: { fontSize: 16, fontWeight: "600" },
  confirm: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
});
