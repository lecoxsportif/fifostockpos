"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MSG_WRONG } from "../../lib/constants";
import { callApi } from "../../lib/data/client";
import { failureDetail, mapItemError } from "../../lib/items/errors";
import { setFlash } from "../../lib/items/flash";
import {
  buildCreateBody,
  buildPatchBody,
  EMPTY_VALUES,
  passesItemSchema,
  validateForm,
  valuesOf,
  type FieldName,
  type FormValues,
  type Parsed,
  type StoredItem,
} from "../../lib/items/validate";
import { SessionEnded } from "../../lib/ui/session-ended";
import { MergeItem } from "./[id]/merge-item";

type Busy = "save" | "check" | "deactivate" | "reactivate" | null;

/**
 * The create and the edit form. The typed text and the pending answers live here, so a failed
 * request (or an ended session) never clears what the Admin typed.
 */
export function ItemEditor({
  initial,
  onMissing,
}: {
  /** The stored item (edit), or undefined (create). */
  initial?: StoredItem;
  /** The server has no such item any more. */
  onMissing?: () => void;
}) {
  const router = useRouter();
  const [stored, setStored] = useState<StoredItem | undefined>(initial);
  // Made once when the form opens; a retry of the same create sends the same id
  const [id] = useState(() => initial?.id ?? crypto.randomUUID());
  const [values, setValues] = useState<FormValues>(
    initial ? valuesOf(initial) : EMPTY_VALUES,
  );
  const [submitted, setSubmitted] = useState(false);
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const editing = initial !== undefined;
  const validation = validateForm(values, stored);
  const errors = submitted && !validation.ok ? validation.errors : {};
  const fieldError = (f: FieldName) =>
    f === "barcode" ? (barcodeError ?? errors.barcode) : errors[f];

  const set = (field: FieldName, text: string) => {
    setValues((v) => ({ ...v, [field]: text }));
    if (field === "barcode") setBarcodeError(null);
    setNotice(null);
  };

  const begin = (what: Exclude<Busy, null>) => {
    // A ref, not state: two clicks in the same frame send one request
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(what);
    return true;
  };
  const end = () => {
    busyRef.current = false;
    if (mounted.current) setBusy(null);
  };

  const goToList = (message: string) => {
    setFlash(message);
    router.push("/items");
  };

  // ---- save ---------------------------------------------------------------

  /** Returns true when the save turned out to have landed (go to the list). */
  async function lookupDuplicate(parsed: Parsed): Promise<boolean> {
    if (parsed.barcode === "") {
      if (editing) {
        setFormError(MSG_WRONG);
        return false;
      }
      const res = await callApi<{ item: { id: string } | null }>(
        "GET",
        `/api/admin/items/lookup?id=${encodeURIComponent(id)}`,
      );
      if (res.ok && res.data.item?.id === id) return true;
      if (mounted.current) setFormError(MSG_WRONG);
      return false;
    }
    let name: string | null = null;
    const res = await callApi<{ item: { id: string; name: string } | null }>(
      "GET",
      `/api/admin/items/lookup?barcode=${encodeURIComponent(parsed.barcode)}`,
    );
    if (res.ok) {
      const row = res.data.item;
      if (row && row.id === id && !editing) return true;
      if (row && row.id !== id) name = row.name;
    }
    if (mounted.current)
      setBarcodeError(
        `Barcode already used by ${name === null ? "another item" : name}`,
      );
    return false;
  }

  async function save() {
    if (busyRef.current) return;
    setSubmitted(true);
    setFormError(null);
    setNotice(null);
    setBarcodeError(null);
    const v = validateForm(values, stored);
    if (!v.ok) return;
    const parsed = v.parsed;
    if (!passesItemSchema(id, parsed, stored?.active ?? true, stored)) {
      setFormError("Check the form and try again");
      return;
    }
    let body: Record<string, unknown>;
    if (stored) {
      body = buildPatchBody(stored, parsed);
      if (Object.keys(body).length === 0) {
        setNotice("No changes to save");
        return;
      }
    } else {
      body = buildCreateBody(id, parsed);
    }
    if (!begin("save")) return;
    try {
      const res = await callApi<{ item: StoredItem | null }>(
        stored ? "PATCH" : "POST",
        stored ? `/api/admin/items/${id}` : "/api/admin/items",
        body,
      );
      if (!mounted.current) return;
      if (res.ok) {
        setSessionEnded(false);
        if (res.data.item === null) {
          if (stored) onMissing?.();
          else setFormError(MSG_WRONG);
          return;
        }
        goToList(`${stored ? "Saved" : "Created"} ${parsed.name}`);
        return;
      }
      const mapped = mapItemError(res, true);
      if (mapped.session) setSessionEnded(true);
      else if (mapped.duplicate) {
        const landed = await lookupDuplicate(parsed);
        if (landed && mounted.current) goToList(`Created ${parsed.name}`);
      } else setFormError(mapped.message);
    } finally {
      end();
    }
  }

  // ---- deactivate and reactivate -----------------------------------------

  /** Runs with the busy slot taken. */
  async function setActive(active: boolean) {
    if (!stored) return;
    try {
      const res = await callApi<{ item: StoredItem | null }>(
        "PATCH",
        `/api/admin/items/${id}`,
        { active },
      );
      if (!mounted.current) return;
      if (!res.ok) {
        const mapped = mapItemError(res, false);
        setConfirm(null);
        if (mapped.session) setSessionEnded(true);
        else setActionError([mapped.message]);
        return;
      }
      setSessionEnded(false);
      if (res.data.item === null) {
        onMissing?.();
        return;
      }
      setStored({ ...stored, active });
      setConfirm(null);
      setResult(`${active ? "Reactivated" : "Deactivated"} ${stored.name}`);
    } finally {
      end();
    }
  }

  async function deactivate() {
    if (!stored || !begin("check")) return;
    setActionError(null);
    setResult(null);
    setNotice(null);
    const res = await callApi<{ total: number }>(
      "GET",
      `/api/admin/items/${id}/stock`,
    );
    if (!mounted.current) return;
    if (!res.ok || typeof res.data.total !== "number") {
      const mapped = res.ok ? null : mapItemError(res, false);
      if (mapped?.session) setSessionEnded(true);
      const extra = res.ok ? null : failureDetail(res);
      setActionError([
        "Could not check the stock. Nothing was changed. Try again.",
        ...(extra ? [extra] : []),
      ]);
      end();
      return;
    }
    setSessionEnded(false);
    if (res.data.total > 0) {
      setConfirm(res.data.total);
      end();
      return;
    }
    setBusy("deactivate");
    await setActive(false);
  }

  async function confirmDeactivate() {
    if (!begin("deactivate")) return;
    setActionError(null);
    await setActive(false);
  }

  async function reactivate() {
    if (!begin("reactivate")) return;
    setActionError(null);
    setResult(null);
    setNotice(null);
    await setActive(true);
  }

  // ---- render --------------------------------------------------------------

  const idle = busy === null;
  const field = (
    name: FieldName,
    label: string,
    extra: { hint?: string; numeric?: boolean; barcode?: boolean } = {},
  ) => {
    const error = fieldError(name);
    const errorId = `item-${name}-error`;
    return (
      <div>
        <label htmlFor={`item-${name}`}>{label}</label>
        {extra.hint ? <p className="hint">{extra.hint}</p> : null}
        <input
          id={`item-${name}`}
          type="text"
          value={values[name]}
          inputMode={extra.numeric ? "numeric" : undefined}
          autoCapitalize={extra.barcode ? "none" : undefined}
          autoComplete="off"
          spellCheck={extra.barcode || extra.numeric ? false : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => set(name, e.target.value)}
        />
        {error ? (
          <p id={errorId} role="alert" className="field-error">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <main>
      <h1>{editing ? "Edit item" : "New item"}</h1>
      {sessionEnded ? <SessionEnded /> : null}
      {stored && !stored.active ? <p className="tag">Inactive</p> : null}
      <div role="status" aria-live="polite">
        {result === null ? null : <p className="label">{result}</p>}
        {notice === null ? null : <p className="notice">{notice}</p>}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {field("name", "Name")}
        {field("unit", "Unit", { hint: "for example 400g tin" })}
        {field("barcode", "Barcode (optional)", { barcode: true })}
        {field("reorderThreshold", "Reorder threshold", { numeric: true })}
        {field("targetStock", "Target stock", { numeric: true })}
        {formError ? <p role="alert">{formError}</p> : null}
        <div className="actions">
          <button type="submit" disabled={!idle}>
            {busy === "save"
              ? "Saving..."
              : editing
                ? "Save changes"
                : "Save item"}
          </button>
          <button
            type="button"
            disabled={!idle}
            onClick={() => router.push("/items")}
          >
            Cancel
          </button>
        </div>
      </form>
      {stored ? (
        <section aria-label="Item status and stock">
          <p>
            <Link href={`/items/${stored.id}/batches`}>Stock and batches</Link>
          </p>
          {actionError
            ? actionError.map((m) => (
                <p key={m} role="alert">
                  {m}
                </p>
              ))
            : null}
          {confirm !== null ? (
            <div className="confirm-box" role="group" aria-label="Confirm">
              <p className="label">
                {`${stored.name} still has ${confirm} in stock. Cashiers will no longer see it and buyers cannot order it. Deactivate anyway?`}
              </p>
              <div className="actions">
                <button
                  type="button"
                  disabled={!idle}
                  onClick={() => void confirmDeactivate()}
                >
                  {busy === "deactivate" ? "Deactivating..." : "Deactivate"}
                </button>
                <button
                  type="button"
                  disabled={!idle}
                  onClick={() => setConfirm(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : stored.active ? (
            <button
              type="button"
              disabled={!idle}
              onClick={() => void deactivate()}
            >
              {busy === "check"
                ? "Checking stock..."
                : busy === "deactivate"
                  ? "Deactivating..."
                  : "Deactivate"}
            </button>
          ) : stored.merged_into ? (
            <p className="tag">Merged into another item</p>
          ) : (
            <button
              type="button"
              disabled={!idle}
              onClick={() => void reactivate()}
            >
              {busy === "reactivate" ? "Reactivating..." : "Reactivate"}
            </button>
          )}
          {stored.active && !stored.merged_into ? (
            <MergeItem item={{ id: stored.id, name: stored.name }} />
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
