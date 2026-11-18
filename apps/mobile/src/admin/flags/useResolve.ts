import { useRef, useState } from "react";
import { getAdminApi } from "../../runtime";
import { useAdminConnection } from "../connection";
import { mapResolveError } from "./errors";
import { RESOLVE_PATH } from "./model";

/** What the Admin has typed for one flag. Held above the offline view, in memory only. */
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
 * The Resolve form of every flag on a screen. `onDone` hears about each outcome that changes
 * what the screen shows: a success or a flag that is already resolved or gone (`reload`), and the
 * loss of access (no reload).
 */
export function useResolve({
  onDone,
}: {
  onDone: (
    message: string,
    change: { flagId: string; reload: boolean; resolved: boolean },
  ) => void;
}): Resolver {
  const { reportError, refresh: refreshBadge } = useAdminConnection();
  const [forms, setForms] = useState<Record<string, ResolveForm>>({});
  const [denied, setDenied] = useState(false);
  const formsRef = useRef(forms);
  const inflight = useRef(new Set<string>());
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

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
    // A ref, not state: two presses in the same frame send one request.
    if (inflight.current.has(id)) return;
    inflight.current.add(id);
    patch(id, { busy: true, error: null });
    try {
      // The note is sent as typed, not trimmed.
      await getAdminApi().request("POST", RESOLVE_PATH, {
        body: { flag_id: id, note: form.note },
      });
      close(id);
      refreshBadge();
      doneRef.current("Flag resolved", {
        flagId: id,
        reload: true,
        resolved: true,
      });
    } catch (e) {
      const out = mapResolveError(e);
      if (out.kind === "connection") reportError(e);
      if (out.kind === "reload") {
        close(id);
        refreshBadge();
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
