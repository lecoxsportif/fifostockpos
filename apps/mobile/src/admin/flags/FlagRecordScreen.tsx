import { UuidSchema } from "@fifostockpos/shared";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, StyleSheet, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { PHOTO_URL_TTL_S } from "../constants";
import { FlagCard, ResolveSection } from "./FlagCard";
import { flagPath, parseFlags, typeLabel, type FlagRow } from "./model";
import { parseRecord, recordPath, type RecordView } from "./record";
import { useResolve } from "./useResolve";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

type FlagState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "missing" }
  | { phase: "ready"; flag: FlagRow };

type RecordState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "missing" }
  | { phase: "ready"; view: RecordView };

/** `/admin/flags/<id>`: a UUID that is not one never reaches the server. */
export function FlagRecordScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!UuidSchema.safeParse(id).success)
    return (
      <AdminScreen title="Flag">
        <Text>This flag could not be found</Text>
      </AdminScreen>
    );
  return <FlagRecordBody id={id} />;
}

function FlagRecordBody({ id }: { id: string }) {
  const { reportError } = useAdminConnection();
  const [flagState, setFlagState] = useState<FlagState>({ phase: "loading" });
  const [result, setResult] = useState<string | null>(null);
  const mounted = useRef(true);
  const gen = useRef(0);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  const loadFlag = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const res = await getAdminApi().request("GET", flagPath(id));
      const rows = parseFlags(await res.text());
      if (!mounted.current || mine !== gen.current) return;
      const flag = rows[0];
      setFlagState(flag ? { phase: "ready", flag } : { phase: "missing" });
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) reportRef.current(e);
      setFlagState((s) => (s.phase === "ready" ? s : { phase: "error" }));
    }
  }, [id]);
  const loadRef = useRef(loadFlag);
  loadRef.current = loadFlag;

  useEffect(() => {
    mounted.current = true;
    void loadRef.current();
    return () => {
      mounted.current = false;
    };
  }, [id]);

  const resolver = useResolve({
    onDone: (message, change) => {
      setResult(message);
      if (change.reload) void loadRef.current();
    },
  });

  const flag = flagState.phase === "ready" ? flagState.flag : null;
  return (
    <AdminScreen title={flag ? typeLabel(flag.type) : "Flag"}>
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {result === null ? null : (
          <View style={styles.result}>
            <Text style={styles.resultText}>{result}</Text>
            <Button title="Dismiss" secondary onPress={() => setResult(null)} />
          </View>
        )}
      </View>
      {flagState.phase === "loading" ? (
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          <ActivityIndicator accessibilityLabel="Loading flag" />
          <Text>Loading flag...</Text>
        </View>
      ) : null}
      {flagState.phase === "error" ? (
        <View style={styles.gap}>
          <Alert>Could not load the flag</Alert>
          <Button
            title="Retry"
            onPress={() => {
              setFlagState({ phase: "loading" });
              void loadFlag();
            }}
          />
        </View>
      ) : null}
      {flagState.phase === "missing" ? (
        <Text>This flag could not be found</Text>
      ) : null}
      {flag ? (
        <View style={styles.gap}>
          <FlagCard flag={flag} showType={false}>
            {flag.status === "open" ? (
              <ResolveSection flagId={flag.id} resolver={resolver} />
            ) : null}
          </FlagCard>
          <RecordSection
            key={`${flag.type}:${flag.referenceId}`}
            flag={flag}
            reportError={reportError}
          />
        </View>
      ) : null}
    </AdminScreen>
  );
}

/** The record the flag points at, read once per flag (Retry reads it again). */
function RecordSection({
  flag,
  reportError,
}: {
  flag: FlagRow;
  reportError: (e: unknown) => void;
}) {
  const [state, setState] = useState<RecordState>({ phase: "loading" });
  const mounted = useRef(true);
  const gen = useRef(0);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setState({ phase: "loading" });
    try {
      const path = recordPath(flag);
      if (path === null) {
        setState({ phase: "ready", view: { lines: [] } });
        return;
      }
      const res = await getAdminApi().request("GET", path);
      const view = parseRecord(flag, await res.text());
      if (!mounted.current || mine !== gen.current) return;
      setState(view ? { phase: "ready", view } : { phase: "missing" });
    } catch (e) {
      if (!mounted.current || mine !== gen.current) return;
      if (isConnectionError(e)) reportRef.current(e);
      setState({ phase: "error" });
    }
  }, [flag.type, flag.referenceId]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  if (state.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel="Loading record" />
        <Text>Loading record...</Text>
      </View>
    );
  if (state.phase === "error")
    return (
      <View style={styles.gap}>
        <Alert>Could not load the record</Alert>
        <Button title="Retry" onPress={() => void load()} />
      </View>
    );
  if (state.phase === "missing")
    return <Text>This record could not be found</Text>;
  return (
    <View testID="flag-record" style={styles.card}>
      {state.view.lines.map((line, i) =>
        line === "Sale line" ? (
          <Text key={i} style={styles.subheading}>
            {line}
          </Text>
        ) : (
          <Text key={i}>{line}</Text>
        ),
      )}
      {state.view.photoPath !== undefined ? (
        <SubmissionPhoto
          path={state.view.photoPath}
          reportError={reportError}
        />
      ) : null}
    </View>
  );
}

type PhotoState =
  { kind: "loading" } | { kind: "error" } | { kind: "ready"; url: string };

/** The purchase photo through a signed URL, which is never shown, logged or stored. */
function SubmissionPhoto({
  path,
  reportError,
}: {
  path: string | null;
  reportError: (e: unknown) => void;
}) {
  const [state, setState] = useState<PhotoState>(
    path === null ? { kind: "error" } : { kind: "loading" },
  );
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  useEffect(() => {
    if (path === null) return;
    let live = true;
    getAdminApi()
      .signStoragePath("purchase-photos", path, PHOTO_URL_TTL_S)
      .then(
        (url) => live && setState({ kind: "ready", url }),
        (e: unknown) => {
          if (!live) return;
          if (isConnectionError(e)) reportRef.current(e);
          setState({ kind: "error" });
        },
      );
    return () => {
      live = false;
    };
  }, [path]);

  if (state.kind === "loading") return <Text>Loading photo...</Text>;
  if (state.kind === "error") return <Text>Photo unavailable</Text>;
  return (
    <Image
      testID="flag-photo"
      accessibilityLabel="Purchase photo"
      source={{ uri: state.url }}
      resizeMode="contain"
      onError={() => setState({ kind: "error" })}
      style={styles.photo}
    />
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  card: {
    gap: 6,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  subheading: { fontSize: 16, fontWeight: "700", marginTop: 4 },
  photo: { height: 240, width: "100%" },
  result: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  resultText: { fontSize: 16, fontWeight: "600" },
});
