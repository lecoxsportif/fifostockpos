"use client";

import { useRef, useState } from "react";
import { callApi } from "../data/client";
import { mapResolveError } from "./errors";

/** What the Admin has typed for one flag. In memory only. */
export interface ResolveForm {
  note: string;
  busy: boolean;
  error: string | null;
}

export interface Resolver {
  /** Flag id to its open form; a flag with no entry has no form. */
  forms: Record<string, ResolveForm>;
  /** The Admin lost access: no Resolve action is offered any more. */
  denied: boolean;
  open(id: string): void;
  setNote(id: string, note: string): void;
  cancel(id: string): void;
  confirm(id: string): void;
}

/** True when the note has something other than whitespace. */
export const hasNote = (note: string) => note.trim() !== "";

/**
 * The Resolve form of every flag on a page. `onDone` hears about each outcome that changes
 * what the page shows: a success or a flag that is already resolved or gone (`reload`), and the
 * loss of access (no reload). `onSessionEnded` hears that the session is over.
 */
export function useResolve({
  onDone,
  onSessionEnded,
}: {
  onDone: (
    message: string,
    change: { flagId: string; reload: boolean; resolved: boolean },
  ) => void;
  onSessionEnded: () => void;
}): Resolver {
  const [forms, setForms] = useState<Record<string, ResolveForm>>({});
  const [denied, setDenied] = useState(false);
  const formsRef = useRef(forms);
  const inflight = useRef(new Set<string>());
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const sessionRef = useRef(onSessionEnded);
  sessionRef.current = onSessionEnded;

  const commit = (next: Record<string, ResolveForm>) => {
    formsRef.current = next;
    setForms(next);
  };
  const patch = (id: string, change: Partial<ResolveForm>) => {
    const cur = formsRef.current[id];
    if (!cur) return;
    commit({ ...formsRef.current, [id]: { ...cur, ...change } });
  };
  const close = (id: string) => {
    const rest = { ...formsRef.current };
    delete rest[id];
    commit(rest);
  };

  async function confirm(id: string) {
    const form = formsRef.current[id];
    if (!form || !hasNote(form.note)) return;
    // A ref, not state: two clicks in the same frame send one request.
    if (inflight.current.has(id)) return;
    inflight.current.add(id);
    patch(id, { busy: true, error: null });
    try {
      // The note is sent as typed, not trimmed.
      const r = await callApi(
        "POST",
        `/api/admin/flags/${encodeURIComponent(id)}/resolve`,
        { note: form.note },
      );
      if (r.ok) {
        close(id);
        doneRef.current("Flag resolved", {
          flagId: id,
          reload: true,
          resolved: true,
        });
        return;
      }
      const out = mapResolveError(r);
      if (out.kind === "reload") {
        close(id);
        doneRef.current(out.message, {
          flagId: id,
          reload: true,
          resolved: false,
        });
      } else if (out.kind === "denied") {
        close(id);
        setDenied(true);
        doneRef.current(out.message, {
          flagId: id,
          reload: false,
          resolved: false,
        });
      } else if (out.kind === "session") {
        patch(id, { busy: false });
        sessionRef.current();
      } else patch(id, { busy: false, error: out.message });
    } finally {
      inflight.current.delete(id);
    }
  }

  return {
    forms,
    denied,
    open: (id) => {
      if (!formsRef.current[id])
        commit({
          ...formsRef.current,
          [id]: { note: "", busy: false, error: null },
        });
    },
    setNote: (id, note) => patch(id, { note, error: null }),
    cancel: close,
    confirm: (id) => void confirm(id),
  };
}
