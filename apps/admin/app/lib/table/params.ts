import { TABLE_PAGE_SIZE } from "../constants";

export type Dir = "asc" | "desc";

/**
 * The sortable columns of one table: a fixed table of PostgREST column names (nothing from the
 * query string is put into a path). `invert` flips the direction for a column whose text order
 * is the opposite of its stored order (a boolean shown as `Active` / `Inactive`).
 */
export interface TableSpec {
  sorts: Readonly<
    Record<string, { columns: readonly string[]; invert?: boolean }>
  >;
  defaultSort: string;
  defaultDir: Dir;
}

export interface TableState {
  sort: string;
  dir: Dir;
  page: number;
}

interface Params {
  get(name: string): string | null;
}

/** A page number: digits only, 1 or more. Anything else is page 1. */
export function parsePage(v: string | null): number {
  return v !== null && /^[1-9][0-9]{0,6}$/.test(v) ? Number(v) : 1;
}

/** Sort, direction and page from a query string; whatever is not valid is the default. */
export function parseTableState(q: Params, spec: TableSpec): TableState {
  const sort = q.get("sort");
  const dir = q.get("dir");
  const known = sort !== null && Object.hasOwn(spec.sorts, sort);
  if (!known)
    return {
      sort: spec.defaultSort,
      dir: spec.defaultDir,
      page: parsePage(q.get("page")),
    };
  const fallback = sort === spec.defaultSort ? spec.defaultDir : "asc";
  return {
    sort,
    dir: dir === "asc" || dir === "desc" ? dir : fallback,
    page: parsePage(q.get("page")),
  };
}

/** `order=<column>.<dir>.nullslast,id.asc`: empty values last in both directions, ties by id. */
export function orderParam(spec: TableSpec, s: TableState): string {
  const col = spec.sorts[s.sort] ?? spec.sorts[spec.defaultSort]!;
  const dir: Dir = col.invert ? (s.dir === "asc" ? "desc" : "asc") : s.dir;
  const parts = col.columns.map((c) => `${c}.${dir}.nullslast`);
  if (!col.columns.includes("id")) parts.push("id.asc");
  return `order=${parts.join(",")}`;
}

export const pageCount = (total: number) =>
  Math.max(1, Math.ceil(total / TABLE_PAGE_SIZE));

/** The total of `Content-Range` (`0-24/60` or `*\/0`), or null when it cannot be read. */
export function totalOf(header: string | null): number | null {
  const m = /^(?:\*|\d+-\d+)\/(\d+)$/.exec(header ?? "");
  return m ? Number(m[1]) : null;
}

/** `60 rows` when everything fits one page, else `Showing 26-50 of 60`. */
export function countLine(page: number, total: number): string {
  if (total <= TABLE_PAGE_SIZE) return total === 1 ? "1 row" : `${total} rows`;
  const first = (page - 1) * TABLE_PAGE_SIZE + 1;
  const last = Math.min(total, page * TABLE_PAGE_SIZE);
  return `Showing ${first}-${last} of ${total}`;
}

/** The next sort after a click on a header: ascending first, then descending, then ascending. */
export function nextSort(
  s: TableState,
  key: string,
): { sort: string; dir: Dir } {
  if (s.sort === key)
    return { sort: key, dir: s.dir === "asc" ? "desc" : "asc" };
  return { sort: key, dir: "asc" };
}
