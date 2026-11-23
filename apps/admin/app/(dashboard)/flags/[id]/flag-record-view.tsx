"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../../../lib/data/client";
import type { FlagDetail } from "../../../lib/flags/api";
import { typeLabel } from "../../../lib/flags/model";
import { useResolve } from "../../../lib/flags/use-resolve";
import { PhotoView } from "../../../lib/ui/photo-view";
import { SessionEnded } from "../../../lib/ui/session-ended";
import { FlagCard, ResolveSection } from "../flag-card";

type State =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; detail: FlagDetail };

/** `/flags/<id>`: one flag, read-only, with the record it points at. */
export function FlagRecordView({ id }: { id: string }) {
  const [state, setState] = useState<State>({ phase: "loading" });
  const [result, setResult] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const mounted = useRef(true);
  const gen = useRef(0);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    const res = await callApi<FlagDetail>(
      "GET",
      `/api/admin/flags/${encodeURIComponent(id)}`,
    );
    if (!mounted.current || mine !== gen.current) return;
    if (res.ok) setState({ phase: "ready", detail: res.data });
    else {
      if (res.kind === "unauthorized") setSessionEnded(true);
      // A page already on screen stays when a reload fails
      setState((s) => (s.phase === "ready" ? s : { phase: "error" }));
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

  const resolver = useResolve({
    onSessionEnded: () => setSessionEnded(true),
    onDone: (message, change) => {
      setResult(message);
      if (change.reload) void loadRef.current();
    },
  });

  const flag = state.phase === "ready" ? state.detail.flag : null;
  const record = state.phase === "ready" ? state.detail.record : null;
  return (
    <main>
      <h1>{flag ? typeLabel(flag.type) : "Flag"}</h1>
      <p>
        <Link href="/flags">Back to flags</Link>
      </p>
      {sessionEnded ? <SessionEnded /> : null}
      <div aria-live="polite">
        {result === null ? null : (
          <div className="notice">
            <span>{result}</span>{" "}
            <button type="button" onClick={() => setResult(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      {state.phase === "loading" ? <p role="status">Loading...</p> : null}
      {state.phase === "error" ? (
        <div>
          <p role="alert">Could not load the record</p>
          <button
            type="button"
            onClick={() => {
              setState({ phase: "loading" });
              void load();
            }}
          >
            Retry
          </button>
        </div>
      ) : null}
      {state.phase === "ready" && flag === null ? (
        <p>This flag could not be found</p>
      ) : null}
      {flag ? (
        <div className="stack">
          <FlagCard flag={flag} showType={false}>
            {flag.status === "open" ? (
              <ResolveSection flagId={flag.id} resolver={resolver} />
            ) : null}
          </FlagCard>
          {record === null ? null : record.failed ? (
            <div>
              <p role="alert">Could not load the record</p>
              <button type="button" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : record.view === null ? (
            <p>This record could not be found</p>
          ) : (
            <section className="card" data-testid="flag-record">
              {record.view.lines.map((line, i) =>
                line === "Sale line" ? (
                  <h2 key={i} className="subheading">
                    {line}
                  </h2>
                ) : (
                  <p key={i}>{line}</p>
                ),
              )}
              {record.view.photoPath !== undefined ? (
                <PhotoView
                  path={record.view.photoPath}
                  itemName={record.view.itemName ?? "item"}
                  onSessionEnded={() => setSessionEnded(true)}
                />
              ) : null}
            </section>
          )}
        </div>
      ) : null}
    </main>
  );
}
