"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  actionLabel,
  actorLabel,
  fieldLines,
  targetLabel,
  whenLabel,
  type AuditRow,
} from "../../../lib/audit/model";
import { callApi } from "../../../lib/data/client";
import { isUuidText } from "../../../lib/items/ids";
import { SessionEnded } from "../../../lib/ui/session-ended";

const MISSING = "This entry no longer exists";

type Phase =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; session: boolean }
  | { kind: "ready"; row: AuditRow };

/** The time to the second, in the browser's local time. */
function exactTime(iso: string): string {
  const d = new Date(iso.replace(/(\.\d{3})\d+/, "$1"));
  if (Number.isNaN(d.getTime()))
    return whenLabel({ createdAt: iso } as AuditRow);
  const seconds = String(d.getSeconds()).padStart(2, "0");
  return whenLabel({ createdAt: iso } as AuditRow).replace(
    /(\d{2}:\d{2})$/,
    `$1:${seconds}`,
  );
}

/** `/audit/<id>`: a UUID that is not one never reaches the server. */
export function AuditEntry({ id }: { id: string }) {
  if (!isUuidText(id)) return <Frame body={<Missing />} />;
  return <Loaded id={id} />;
}

function Missing() {
  return (
    <>
      <p>{MISSING}</p>
      <p>
        <Link href="/audit">Back to the audit log</Link>
      </p>
    </>
  );
}

function Frame({ body }: { body: React.ReactNode }) {
  return (
    <main>
      <h1>Audit entry</h1>
      {body}
    </main>
  );
}

function Loaded({ id }: { id: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    setPhase({ kind: "loading" });
    const res = await callApi<{ row: AuditRow | null }>(
      "GET",
      `/api/admin/audit/${id}`,
    );
    if (mine !== gen.current) return;
    if (!res.ok)
      setPhase({ kind: "error", session: res.kind === "unauthorized" });
    else
      setPhase(
        res.data.row
          ? { kind: "ready", row: res.data.row }
          : { kind: "missing" },
      );
  }, [id]);
  useEffect(() => {
    void load();
    return () => {
      gen.current++;
    };
  }, [load]);

  if (phase.kind === "missing") return <Frame body={<Missing />} />;
  return (
    <Frame
      body={
        <>
          <p>
            <Link href="/audit">Back to the audit log</Link>
          </p>
          {phase.kind === "loading" ? <p role="status">Loading...</p> : null}
          {phase.kind === "error" ? (
            <div>
              {phase.session ? <SessionEnded /> : null}
              <p role="alert">Could not load the entry</p>
              <button type="button" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : null}
          {phase.kind === "ready" ? <Entry row={phase.row} /> : null}
        </>
      }
    />
  );
}

function Entry({ row }: { row: AuditRow }) {
  return (
    <>
      <dl className="fields">
        <div>
          <dt>Actor</dt>
          <dd>{actorLabel(row)}</dd>
        </div>
        <div>
          <dt>Action</dt>
          <dd>{actionLabel(row.action)}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{targetLabel(row)}</dd>
        </div>
        <div>
          <dt>Time</dt>
          <dd>{exactTime(row.createdAt)}</dd>
        </div>
      </dl>
      <Fields title="Before" fields={row.before} />
      <Fields title="After" fields={row.after} />
    </>
  );
}

/** Each field as `name: value`; a null `before` reads `Nothing before`. */
function Fields({
  title,
  fields,
}: {
  title: string;
  fields: Record<string, unknown> | null;
}) {
  return (
    <section>
      <h2>{title}</h2>
      {fields === null ? (
        <p>Nothing before</p>
      ) : (
        <ul className="plain-list">
          {fieldLines(fields).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
