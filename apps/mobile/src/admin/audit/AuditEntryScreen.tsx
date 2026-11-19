import { UuidSchema } from "@fifostockpos/shared";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Alert, Button, styles as ui } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { AuditSummary } from "./AuditScreen";
import { auditEntryPath, fieldLines, parseAudit, type AuditRow } from "./model";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

type State =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "missing" }
  | { phase: "ready"; row: AuditRow };

const MISSING = "This entry no longer exists";

/** `/admin/audit/<id>`: a UUID that is not one never reaches the server. Read-only. */
export function AuditEntryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!UuidSchema.safeParse(id).success)
    return (
      <AdminScreen title="Audit entry">
        <Text>{MISSING}</Text>
      </AdminScreen>
    );
  return <AuditEntryBody id={id} />;
}

function AuditEntryBody({ id }: { id: string }) {
  const { reportError, status } = useAdminConnection();
  const [state, setState] = useState<State>({ phase: "loading" });
  const stateRef = useRef(state);
  stateRef.current = state;
  const mounted = useRef(true);
  const gen = useRef(0);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  const load = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const res = await getAdminApi().request("GET", auditEntryPath(id));
      const row = parseAudit(await res.text())[0];
      if (!mounted.current || mine !== gen.current) return;
      setState(row ? { phase: "ready", row } : { phase: "missing" });
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) reportRef.current(e);
      setState({ phase: "error" });
    }
  }, [id]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    mounted.current = true;
    void loadRef.current();
    return () => {
      mounted.current = false;
    };
  }, [id]);

  // The failure that took the screen offline is retried when the connection returns.
  useEffect(() => {
    if (status === "online" && stateRef.current.phase === "error") {
      setState({ phase: "loading" });
      void loadRef.current();
    }
  }, [status]);

  return (
    <AdminScreen title="Audit entry">
      {state.phase === "loading" ? (
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          <ActivityIndicator accessibilityLabel="Loading entry" />
          <Text>Loading entry...</Text>
        </View>
      ) : null}
      {state.phase === "error" ? (
        <View style={styles.gap}>
          <Alert>Could not load the entry</Alert>
          <Button
            title="Retry"
            onPress={() => {
              setState({ phase: "loading" });
              void load();
            }}
          />
        </View>
      ) : null}
      {state.phase === "missing" ? <Text>{MISSING}</Text> : null}
      {state.phase === "ready" ? (
        <View style={styles.gap} testID="audit-entry">
          <AuditSummary row={state.row} />
          <Section title="Before" fields={state.row.before} />
          <Section title="After" fields={state.row.after} />
        </View>
      ) : null}
    </AdminScreen>
  );
}

/** Each field as `name: value`; a null `before` reads `Nothing before`. */
function Section({
  title,
  fields,
}: {
  title: string;
  fields: Record<string, unknown> | null;
}) {
  return (
    <View style={styles.section} testID={`audit-${title.toLowerCase()}`}>
      <Text style={ui.label}>{title}</Text>
      {fields === null ? (
        <Text>Nothing before</Text>
      ) : (
        fieldLines(fields).map((line) => <Text key={line}>{line}</Text>)
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  section: {
    gap: 4,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
});
