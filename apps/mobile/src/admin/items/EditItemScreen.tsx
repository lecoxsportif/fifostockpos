import { UuidSchema } from "@fifostockpos/shared";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { ItemEditor } from "./ItemEditor";
import { failureDetail, mapItemError } from "./errors";
import { itemPath } from "./paths";
import { parseStoredItem } from "./rows";
import type { StoredItem } from "./validate";

type Phase =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; detail: string | null }
  | { kind: "ready"; item: StoredItem };

/** `/admin/items/<id>`: a UUID that is not one never reaches the server. */
export function EditItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!UuidSchema.safeParse(id).success)
    return (
      <AdminScreen title="Edit item">
        <Text>Item not found</Text>
      </AdminScreen>
    );
  return <Loader id={id} />;
}

function Loader({ id }: { id: string }) {
  const { status, reportError } = useAdminConnection();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const mounted = useRef(true);
  const generation = useRef(0);
  const statusRef = useRef(status);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  const load = useCallback(async () => {
    const mine = ++generation.current;
    setPhase({ kind: "loading" });
    try {
      const res = await getAdminApi().request("GET", itemPath(id));
      const item = parseStoredItem(await res.text());
      if (!mounted.current || mine !== generation.current) return;
      setPhase(item ? { kind: "ready", item } : { kind: "missing" });
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      if (mapItemError(e, false).connection) reportRef.current(e);
      setPhase({ kind: "error", detail: failureDetail(e) });
    }
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  // The connection came back while the read had failed: read again.
  useEffect(() => {
    const before = statusRef.current;
    statusRef.current = status;
    if (
      before === "offline" &&
      status === "online" &&
      phaseRef.current.kind === "error"
    )
      void load();
  }, [status, load]);

  if (phase.kind === "ready")
    return (
      <ItemEditor
        key={phase.item.id}
        initial={phase.item}
        onMissing={() => setPhase({ kind: "missing" })}
      />
    );
  return (
    <AdminScreen title="Edit item">
      {phase.kind === "loading" ? <Text>Loading...</Text> : null}
      {phase.kind === "missing" ? <Text>Item not found</Text> : null}
      {phase.kind === "error" ? (
        <View style={{ gap: 12 }}>
          <Alert>Could not load the item</Alert>
          {phase.detail ? <Alert>{phase.detail}</Alert> : null}
          <Button title="Try again" onPress={() => void load()} />
        </View>
      ) : null}
    </AdminScreen>
  );
}
