"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../../../lib/data/client";
import { failureDetail } from "../../../lib/items/errors";
import { isUuidText } from "../../../lib/items/ids";
import type { StoredItem } from "../../../lib/items/validate";
import { SessionEnded } from "../../../lib/ui/session-ended";
import { ItemEditor } from "../item-editor";

type Phase =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; detail: string | null; session: boolean }
  | { kind: "ready"; item: StoredItem };

/** `/items/<id>`: a UUID that is not one never reaches the server. */
export function EditItem({ id }: { id: string }) {
  if (!isUuidText(id))
    return (
      <main>
        <h1>Edit item</h1>
        <p>Item not found</p>
      </main>
    );
  return <Loader id={id} />;
}

function Loader({ id }: { id: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const mounted = useRef(true);
  const gen = useRef(0);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setPhase({ kind: "loading" });
    const res = await callApi<{ item: StoredItem | null }>(
      "GET",
      `/api/admin/items/${id}`,
    );
    if (!mounted.current || mine !== gen.current) return;
    if (!res.ok)
      setPhase({
        kind: "error",
        detail: failureDetail(res),
        session: res.kind === "unauthorized",
      });
    else
      setPhase(
        res.data.item
          ? { kind: "ready", item: res.data.item }
          : { kind: "missing" },
      );
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  if (phase.kind === "ready")
    return (
      <ItemEditor
        key={phase.item.id}
        initial={phase.item}
        onMissing={() => setPhase({ kind: "missing" })}
      />
    );
  return (
    <main>
      <h1>Edit item</h1>
      {phase.kind === "loading" ? <p role="status">Loading...</p> : null}
      {phase.kind === "missing" ? <p>Item not found</p> : null}
      {phase.kind === "error" ? (
        <div>
          {phase.session ? <SessionEnded /> : null}
          <p role="alert">Could not load the item</p>
          {phase.detail ? <p role="alert">{phase.detail}</p> : null}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}
    </main>
  );
}
