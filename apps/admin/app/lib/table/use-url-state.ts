"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface UrlState {
  /** False until the address has been read (the first render has no `window`). */
  ready: boolean;
  params: URLSearchParams;
  /** Sets or (with `null`) removes query parameters; a new history entry unless `replace`. */
  update(patch: Record<string, string | null>, replace?: boolean): void;
}

/**
 * The query string of the address as state: Next, Previous, a reload, the Back button and a
 * copied link keep a table's sort, filter and page. Reads `window.location` (the first server
 * render knows no address) and follows `popstate`.
 */
export function useUrlState(): UrlState {
  const [search, setSearch] = useState<string | null>(null);
  const current = useRef("");

  useEffect(() => {
    const read = () => {
      current.current = window.location.search;
      setSearch(window.location.search);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);

  const update = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      const next = new URLSearchParams(current.current);
      for (const [k, v] of Object.entries(patch))
        if (v === null) next.delete(k);
        else next.set(k, v);
      const qs = next.toString();
      const url = `${window.location.pathname}${qs === "" ? "" : `?${qs}`}`;
      if (replace) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
      current.current = qs === "" ? "" : `?${qs}`;
      setSearch(current.current);
    },
    [],
  );

  const params = useMemo(() => new URLSearchParams(search ?? ""), [search]);
  return { ready: search !== null, params, update };
}
