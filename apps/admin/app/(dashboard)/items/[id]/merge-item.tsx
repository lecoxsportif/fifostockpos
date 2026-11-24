"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MSG_WRONG, TABLE_SEARCH_DEBOUNCE_MS } from "../../../lib/constants";
import { callApi } from "../../../lib/data/client";
import { mapItemError, mapMergeError } from "../../../lib/items/errors";
import { setFlash } from "../../../lib/items/flash";
import type { MergePreview } from "../../../lib/items/api";
import type { ItemRow } from "../../../lib/items/rows";
import { SessionEnded } from "../../../lib/ui/session-ended";

type Step =
  | { kind: "closed" }
  | { kind: "pick" }
  | { kind: "loading"; target: ItemRow }
  | { kind: "confirm"; target: ItemRow; counts: MergePreview };

/**
 * `Merge into another item` (#58): pick the item that stays, read what would move from the
 * database, confirm. Everything is done by one database function; the item list and the audit
 * log show the result. The caller shows this only for an active item that is not merged.
 */
export function MergeItem({ item }: { item: { id: string; name: string } }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: "closed" });
  const [text, setText] = useState("");
  const [results, setResults] = useState<ItemRow[] | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [merging, setMerging] = useState(false);
  const busy = useRef(false);
  // A merge that got no answer may have landed: the next attempt checks before it reports
  const uncertain = useRef(false);
  const mounted = useRef(true);
  const searchGen = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The search: the first list comes at once, later typing waits for a pause
  const first = useRef(true);
  const picking = step.kind === "pick";
  useEffect(() => {
    if (!picking) {
      first.current = true;
      return;
    }
    const mine = ++searchGen.current;
    const run = async () => {
      const q = encodeURIComponent(text.trim());
      const res = await callApi<{ rows: ItemRow[] }>(
        "GET",
        `/api/admin/items?status=active&q=${q}`,
      );
      if (!mounted.current || mine !== searchGen.current) return;
      if (!res.ok) {
        if (res.kind === "unauthorized") setSessionEnded(true);
        setSearchFailed(true);
        setResults(null);
        return;
      }
      setSearchFailed(false);
      setSessionEnded(false);
      setResults(res.data.rows.filter((r) => r.active && r.id !== item.id));
    };
    const wait = first.current ? 0 : TABLE_SEARCH_DEBOUNCE_MS;
    first.current = false;
    const timer = setTimeout(() => void run(), wait);
    return () => clearTimeout(timer);
  }, [picking, text, item.id]);

  async function choose(target: ItemRow) {
    setError(null);
    setStep({ kind: "loading", target });
    const res = await callApi<MergePreview>(
      "GET",
      `/api/admin/items/${item.id}/merge-preview`,
    );
    if (!mounted.current) return;
    if (!res.ok) {
      const mapped = mapItemError(res, false);
      if (mapped.session) setSessionEnded(true);
      setError(
        `Could not read what would move. Nothing was changed. ${mapped.session ? "" : mapped.message}`.trim(),
      );
      setStep({ kind: "pick" });
      return;
    }
    setSessionEnded(false);
    setStep({ kind: "confirm", target, counts: res.data });
  }

  function done(target: ItemRow) {
    setFlash(`Merged "${item.name}" into "${target.name}"`);
    router.push("/items");
  }

  async function merge(target: ItemRow) {
    // A ref, not state: two clicks in the same frame send one request
    if (busy.current) return;
    busy.current = true;
    setMerging(true);
    setError(null);
    try {
      const res = await callApi<{ done: true }>(
        "POST",
        "/api/admin/items/merge",
        {
          survivor_id: target.id,
          duplicate_id: item.id,
        },
      );
      if (!mounted.current) return;
      if (res.ok) {
        setSessionEnded(false);
        done(target);
        return;
      }
      if (res.kind === "no_answer") uncertain.current = true;
      if (res.code === "55000" && uncertain.current) {
        // The first try may have landed: look before saying it failed
        const check = await callApi<{
          item: { merged_into?: string | null } | null;
        }>("GET", `/api/admin/items/${item.id}`);
        if (!mounted.current) return;
        if (check.ok && check.data.item?.merged_into === target.id) {
          done(target);
          return;
        }
      }
      const mapped = mapMergeError(res);
      if (mapped.session) setSessionEnded(true);
      else setError(mapped.message);
    } finally {
      busy.current = false;
      if (mounted.current) setMerging(false);
    }
  }

  function cancel() {
    setStep({ kind: "closed" });
    setText("");
    setResults(null);
    setError(null);
  }

  if (step.kind === "closed")
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            setStep({ kind: "pick" });
            setSearchFailed(false);
          }}
        >
          Merge into another item
        </button>
      </div>
    );

  return (
    <section aria-label="Merge into another item">
      {sessionEnded ? <SessionEnded /> : null}
      {error ? <p role="alert">{error}</p> : null}
      {step.kind === "confirm" ? (
        <div className="confirm-box" role="group" aria-label="Confirm merge">
          <p className="label">{`Merge "${item.name}" into "${step.target.name}"?`}</p>
          <p>{`${step.counts.batches} batches (${step.counts.units} units in stock) and ${step.counts.submissions} submissions move to "${step.target.name}".`}</p>
          <p>{`"${item.name}" is kept but turned off. Past sales stay on "${item.name}".`}</p>
          <p>This cannot be undone here.</p>
          <div className="actions">
            <button
              type="button"
              disabled={merging}
              onClick={() => void merge(step.target)}
            >
              {merging ? "Merging..." : "Merge items"}
            </button>
            <button type="button" disabled={merging} onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <label htmlFor="merge-search">Merge into</label>
          <input
            id="merge-search"
            type="text"
            value={text}
            autoComplete="off"
            disabled={step.kind === "loading"}
            onChange={(e) => setText(e.target.value)}
          />
          {step.kind === "loading" ? <p role="status">Loading...</p> : null}
          {searchFailed ? (
            <p role="alert">{`Could not search the items. ${MSG_WRONG}`}</p>
          ) : results === null ? null : results.length === 0 ? (
            <p>No items match</p>
          ) : (
            <ul className="plain-list" aria-label="Items to merge into">
              {results.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    disabled={step.kind === "loading"}
                    onClick={() => void choose(r)}
                  >
                    {r.barcode ? `${r.name} (${r.barcode})` : r.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            <button type="button" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
