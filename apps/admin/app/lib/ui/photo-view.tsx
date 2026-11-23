"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PHOTO_URL_REUSE_S } from "../constants";
import { callApi } from "../data/client";

type State =
  { kind: "loading" } | { kind: "error" } | { kind: "ready"; url: string };

/**
 * A purchase photo. The signed URL is only ever the `src` of the image: never shown as text,
 * logged or stored. It is reused while younger than `PHOTO_URL_REUSE_S`; `Retry` always signs a
 * new one, and so does opening the full-size view once the old one is stale.
 */
export function PhotoView({
  path,
  itemName,
  onSessionEnded,
}: {
  path: string | null;
  itemName: string;
  onSessionEnded: () => void;
}) {
  const [card, setCard] = useState<State>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<State>({ kind: "loading" });
  const signed = useRef<{ url: string; at: number } | null>(null);
  const mounted = useRef(true);
  const cardSeq = useRef(0);
  const dialogSeq = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sessionRef = useRef(onSessionEnded);
  sessionRef.current = onSessionEnded;

  /** A cached URL younger than the reuse time, or a new one (always when `fresh`); null on failure. */
  async function urlFor(fresh: boolean): Promise<string | null> {
    const hit = signed.current;
    if (!fresh && hit && Date.now() - hit.at < PHOTO_URL_REUSE_S * 1000)
      return hit.url;
    const r = await callApi<{ url: string }>("POST", "/api/admin/photo", {
      path,
    });
    if (!r.ok) {
      if (r.kind === "unauthorized") sessionRef.current();
      return null;
    }
    signed.current = { url: r.data.url, at: Date.now() };
    return r.data.url;
  }

  async function loadCard(fresh: boolean) {
    const mine = ++cardSeq.current;
    setCard({ kind: "loading" });
    const url = await urlFor(fresh);
    if (!mounted.current || mine !== cardSeq.current) return;
    setCard(url === null ? { kind: "error" } : { kind: "ready", url });
  }

  async function loadDialog(fresh: boolean) {
    const mine = ++dialogSeq.current;
    setDialog({ kind: "loading" });
    const url = await urlFor(fresh);
    if (!mounted.current || mine !== dialogSeq.current) return;
    setDialog(url === null ? { kind: "error" } : { kind: "ready", url });
  }

  useEffect(() => {
    mounted.current = true;
    if (path !== null) void loadCard(false);
    return () => {
      mounted.current = false;
    };
  }, [path]);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  function close() {
    setOpen(false);
    dialogSeq.current++;
    trigger.current?.focus();
  }

  function openFull() {
    setOpen(true);
    void loadDialog(false);
  }

  /** Tab stays inside the dialog */
  function trap(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab") return;
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled])"),
    );
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  if (path === null)
    return (
      <div className="photo-frame">
        <p>No photo</p>
      </div>
    );
  const alt = `Photo for ${itemName}`;
  return (
    <div className="photo-frame">
      {card.kind === "loading" ? (
        <p role="status">Loading photo...</p>
      ) : card.kind === "error" ? (
        <div role="alert">
          <p>Photo could not be loaded</p>
          <button type="button" onClick={() => void loadCard(true)}>
            Retry
          </button>
        </div>
      ) : (
        <button
          type="button"
          ref={trigger}
          className="photo-button"
          onClick={openFull}
        >
          <img
            className="photo-image"
            src={card.url}
            alt={alt}
            onError={() => setCard({ kind: "error" })}
          />
        </button>
      )}
      {open ? (
        <div
          className="photo-modal"
          role="dialog"
          aria-modal="true"
          aria-label={alt}
          onKeyDown={trap}
        >
          <div className="photo-modal-body">
            <button type="button" ref={closeButton} onClick={close}>
              Close
            </button>
            {dialog.kind === "loading" ? (
              <p role="status">Loading photo...</p>
            ) : dialog.kind === "error" ? (
              <div role="alert">
                <p>Photo could not be loaded</p>
                <button type="button" onClick={() => void loadDialog(true)}>
                  Retry
                </button>
              </div>
            ) : (
              <img
                className="photo-full"
                src={dialog.url}
                alt={alt}
                onError={() => setDialog({ kind: "error" })}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
