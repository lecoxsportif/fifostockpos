"use client";

import type { ReactNode } from "react";
import { formatDateTime } from "../../lib/approvals/format";
import { FLAG_NOTE_MAX } from "../../lib/constants";
import { resolverLabel, typeLabel, type FlagRow } from "../../lib/flags/model";
import { summarize } from "../../lib/flags/summary";
import {
  hasNote,
  type ResolveForm,
  type Resolver,
} from "../../lib/flags/use-resolve";

/** One flag: type, state in words, time, summary and (when resolved) who, when and the note. */
export function FlagCard({
  flag,
  children,
  showType = true,
}: {
  flag: FlagRow;
  children?: ReactNode;
  showType?: boolean;
}) {
  return (
    <article className="card card-flag" data-testid={`flag-${flag.id}`}>
      {showType ? <h2 className="flag-type">{typeLabel(flag.type)}</h2> : null}
      <p className="label">
        {flag.status === "open" ? "Status: Open" : "Status: Resolved"}
      </p>
      <p>{`Raised ${formatDateTime(flag.createdAt)}`}</p>
      <p>{summarize(flag.type, flag.details)}</p>
      {flag.status === "resolved" ? (
        <div>
          <p>{`Resolved by ${resolverLabel(flag.resolvedBy)}`}</p>
          <p>
            {flag.resolvedAt === null
              ? "Resolved time unknown"
              : `Resolved ${formatDateTime(flag.resolvedAt)}`}
          </p>
          <p className="note-text">{`Note: ${flag.note ?? ""}`}</p>
        </div>
      ) : null}
      {children}
    </article>
  );
}

/** The Resolve action of an open flag: a button, then the note field with Confirm and Cancel. */
export function ResolveSection({
  flagId,
  resolver,
}: {
  flagId: string;
  resolver: Resolver;
}) {
  const form = resolver.forms[flagId];
  if (resolver.denied) return null;
  if (!form)
    return (
      <div className="actions">
        <button type="button" onClick={() => resolver.open(flagId)}>
          Resolve
        </button>
      </div>
    );
  return (
    <ResolveFields
      flagId={flagId}
      form={form}
      onNote={(t) => resolver.setNote(flagId, t)}
      onConfirm={() => resolver.confirm(flagId)}
      onCancel={() => resolver.cancel(flagId)}
    />
  );
}

function ResolveFields({
  flagId,
  form,
  onNote,
  onConfirm,
  onCancel,
}: {
  flagId: string;
  form: ResolveForm;
  onNote: (t: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const blank = !hasNote(form.note);
  const id = `note-${flagId}`;
  const hintId = `note-hint-${flagId}`;
  return (
    <div className="stack">
      <label htmlFor={id}>Resolution note</label>
      <textarea
        id={id}
        maxLength={FLAG_NOTE_MAX}
        value={form.note}
        onChange={(e) => onNote(e.target.value)}
        disabled={form.busy}
        aria-describedby={blank ? hintId : undefined}
      />
      {blank ? <p id={hintId}>Enter a note to resolve this flag</p> : null}
      {form.error ? <p role="alert">{form.error}</p> : null}
      <div className="actions" aria-live="polite">
        <button
          type="button"
          disabled={blank || form.busy}
          aria-busy={form.busy}
          onClick={onConfirm}
        >
          {form.busy ? "Resolving..." : "Confirm"}
        </button>
        <button type="button" disabled={form.busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
