"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TABLE_PAGE_SIZE } from "../constants";
import { callApi } from "../data/client";
import type { Fail } from "../data/types";
import {
  nextSort,
  pageCount,
  parseTableState,
  type TableSpec,
  type TableState,
} from "./params";
import { useUrlState } from "./use-url-state";

/** What a table view needs, whether the rows come page by page or all at once. */
export interface TableController<T> {
  ready: boolean;
  state: TableState;
  /** The filter values of the address (`""` for a filter that is not set). */
  filters: Record<string, string>;
  phase: "loading" | "error" | "ready";
  rows: T[];
  total: number;
  page: number;
  pages: number;
  lastOk: Date | null;
  /** The last load failed after rows were shown: the old rows stay */
  refreshFailed: boolean;
  /** The session ended (401): the rows and typed text stay */
  sessionEnded: boolean;
  /** Not an Admin (any more): no rows */
  forbidden: boolean;
  /** Some filter is set */
  filtered: boolean;
  sortBy(key: string): void;
  setFilters(patch: Record<string, string>): void;
  clearFilters(): void;
  goTo(page: number): void;
  retry(): void;
  reload(): void;
}

export interface TableOptions {
  spec: TableSpec;
  /** The names of the filters kept in the address */
  filters: readonly string[];
  /** Put before `sort`, `dir`, `page` and the filters in the address, for a second table on a page */
  prefix?: string;
}

/** Sort, filter and page of a table from the address; the common part of both table hooks. */
function useTableAddress({ spec, filters, prefix = "" }: TableOptions) {
  const url = useUrlState();
  const state = useMemo(
    () =>
      parseTableState({ get: (n: string) => url.params.get(prefix + n) }, spec),
    [url.params, spec, prefix],
  );
  const values = useMemo(() => {
    const out: Record<string, string> = {};
    for (const f of filters) out[f] = url.params.get(prefix + f) ?? "";
    return out;
  }, [url.params, filters, prefix]);
  const filtered = filters.some((f) => values[f] !== "");

  const sortBy = (key: string) => {
    const n = nextSort(state, key);
    url.update({
      [prefix + "sort"]: n.sort,
      [prefix + "dir"]: n.dir,
      [prefix + "page"]: null,
    });
  };
  const setFilters = (patch: Record<string, string>) => {
    const p: Record<string, string | null> = { [prefix + "page"]: null };
    for (const [k, v] of Object.entries(patch))
      p[prefix + k] = v === "" ? null : v;
    url.update(p);
  };
  const clearFilters = () => {
    const p: Record<string, string | null> = { [prefix + "page"]: null };
    for (const f of filters) p[prefix + f] = null;
    url.update(p);
  };
  const goTo = (page: number) =>
    url.update({ [prefix + "page"]: page <= 1 ? null : String(page) });
  return {
    url,
    state,
    values,
    filtered,
    sortBy,
    setFilters,
    clearFilters,
    goTo,
  };
}

interface Loaded<T> {
  key: string;
  rows: T[];
  total: number;
  page: number;
  at: Date;
}

/**
 * A table the endpoint pages: sort, filters and page go to the endpoint as query parameters,
 * and only the answer to the newest request counts (a late older answer is dropped). Loads on
 * open, on a changed sort, filter or page, and on `reload`; never on a timer (#165).
 */
export function useTable<T>(
  endpoint: string,
  options: TableOptions,
): TableController<T> {
  const a = useTableAddress(options);
  const { url, state, values } = a;
  const [data, setData] = useState<Loaded<T> | null>(null);
  const [failure, setFailure] = useState<{
    key: string;
    kind: Fail["kind"];
  } | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const gen = useRef(0);
  const skip = useRef<string | null>(null);
  const mounted = useRef(true);
  const urlRef = useRef(url);
  urlRef.current = url;

  const key = useMemo(() => {
    const q = new URLSearchParams();
    q.set("sort", state.sort);
    q.set("dir", state.dir);
    q.set("page", String(state.page));
    for (const f of options.filters) if (values[f] !== "") q.set(f, values[f]!);
    return `${endpoint}?${q.toString()}`;
  }, [endpoint, state, values, options.filters]);

  const run = useCallback(
    async (k: string) => {
      const mine = ++gen.current;
      const res = await callApi<{ rows: T[]; total: number; page: number }>(
        "GET",
        k,
      );
      if (!mounted.current || mine !== gen.current) return;
      if (!res.ok) {
        if (res.kind === "unauthorized") setSessionEnded(true);
        // Never keep rows after the access was taken away
        if (res.kind === "forbidden") setData(null);
        setFailure({ key: k, kind: res.kind });
        return;
      }
      const d = res.data;
      if (
        !Array.isArray(d?.rows) ||
        typeof d.total !== "number" ||
        typeof d.page !== "number"
      ) {
        setFailure({ key: k, kind: "bad_response" });
        return;
      }
      let shownKey = k;
      const asked = Number(new URLSearchParams(k.split("?")[1]).get("page"));
      if (d.page !== asked && d.page >= 1) {
        // A page beyond the last: show the last one and fix the address
        const q = new URLSearchParams(k.split("?")[1]);
        q.set("page", String(d.page));
        shownKey = `${endpoint}?${q.toString()}`;
        skip.current = shownKey;
        urlRef.current.update(
          {
            [(options.prefix ?? "") + "page"]:
              d.page <= 1 ? null : String(d.page),
          },
          true,
        );
      }
      setData({
        key: shownKey,
        rows: d.rows,
        total: d.total,
        page: d.page,
        at: new Date(),
      });
      setFailure(null);
      setSessionEnded(false);
    },
    [endpoint, options.prefix],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!url.ready) return;
    if (skip.current === key) {
      skip.current = null;
      return;
    }
    void run(key);
  }, [key, url.ready, run]);

  const mine = data !== null && data.key === key ? data : null;
  const failed = failure !== null && failure.key === key ? failure : null;
  const phase: TableController<T>["phase"] = mine
    ? "ready"
    : failed
      ? "error"
      : "loading";
  const total = mine?.total ?? 0;
  return {
    ready: url.ready,
    state,
    filters: values,
    phase,
    rows: mine?.rows ?? [],
    total,
    page: mine?.page ?? state.page,
    pages: pageCount(total),
    lastOk: mine?.at ?? null,
    refreshFailed: mine !== null && failed !== null,
    sessionEnded,
    forbidden: failed?.kind === "forbidden",
    filtered: a.filtered,
    sortBy: a.sortBy,
    setFilters: a.setFilters,
    clearFilters: a.clearFilters,
    goTo: a.goTo,
    retry: () => {
      setFailure(null);
      void run(key);
    },
    reload: () => void run(key),
  };
}

export interface ClientTableOptions<T> extends TableOptions {
  /** The comparison of two rows for a sort key, ascending */
  compare: Record<string, (a: T, b: T) => number>;
  /** Whether a row passes the filters of the address */
  matches: (row: T, filters: Record<string, string>) => boolean;
  /** Tie-break: the row's id */
  idOf: (row: T) => string;
  /** Sort keys whose empty values go last in both directions */
  empty?: Record<string, (row: T) => boolean>;
}

/**
 * A table over rows that are all in the browser (the Users list: its function cannot page).
 * Same address, same controls; `load` runs once on open and on `reload`.
 */
export function useClientTable<T>(
  load: () => Promise<{ ok: true; rows: T[] } | ({ ok: false } & Fail)>,
  options: ClientTableOptions<T>,
): TableController<T> {
  const a = useTableAddress(options);
  const { state, values } = a;
  const [all, setAll] = useState<{ rows: T[]; at: Date } | null>(null);
  const [failure, setFailure] = useState<Fail["kind"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionEnded, setSessionEnded] = useState(false);
  const gen = useRef(0);
  const mounted = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const run = useCallback(async () => {
    const mine = ++gen.current;
    setLoading(true);
    const res = await loadRef.current();
    if (!mounted.current || mine !== gen.current) return;
    setLoading(false);
    if (!res.ok) {
      if (res.kind === "unauthorized") setSessionEnded(true);
      // Never a stale list after a failure (the Admin may not be one any more)
      else setAll(null);
      setFailure(res.kind);
      return;
    }
    setAll({ rows: res.rows, at: new Date() });
    setFailure(null);
    setSessionEnded(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void run();
    return () => {
      mounted.current = false;
    };
  }, [run]);

  const sorted = useMemo(() => {
    if (all === null) return [];
    const o = optionsRef.current;
    const cmp = o.compare[state.sort] ?? o.compare[o.spec.defaultSort]!;
    const isEmpty = o.empty?.[state.sort];
    const sign = state.dir === "asc" ? 1 : -1;
    return all.rows
      .filter((r) => o.matches(r, values))
      .sort((x, y) => {
        if (isEmpty) {
          const ex = isEmpty(x);
          const ey = isEmpty(y);
          if (ex !== ey) return ex ? 1 : -1;
        }
        const c = cmp(x, y) * sign;
        if (c !== 0) return c;
        const ix = o.idOf(x);
        const iy = o.idOf(y);
        return ix < iy ? -1 : ix > iy ? 1 : 0;
      });
  }, [all, state.sort, state.dir, values]);

  const total = sorted.length;
  const pages = pageCount(total);
  const page = Math.min(state.page, pages);
  // A page past the end (a link kept after rows were removed): show the last and fix the address
  const urlUpdate = a.url.update;
  const pageKey = (options.prefix ?? "") + "page";
  useEffect(() => {
    if (all !== null && state.page > pages)
      urlUpdate({ [pageKey]: pages <= 1 ? null : String(pages) }, true);
  }, [all, state.page, pages, urlUpdate, pageKey]);
  const rows = sorted.slice(
    (page - 1) * TABLE_PAGE_SIZE,
    page * TABLE_PAGE_SIZE,
  );
  const phase: TableController<T>["phase"] =
    !a.url.ready || loading
      ? all
        ? "ready"
        : "loading"
      : all
        ? "ready"
        : "error";
  return {
    ready: a.url.ready,
    state,
    filters: values,
    phase,
    rows,
    total,
    page,
    pages,
    lastOk: all?.at ?? null,
    refreshFailed: all !== null && failure !== null,
    sessionEnded,
    forbidden: failure === "forbidden",
    filtered: a.filtered,
    sortBy: a.sortBy,
    setFilters: a.setFilters,
    clearFilters: a.clearFilters,
    goTo: a.goTo,
    retry: () => void run(),
    reload: () => void run(),
  };
}
