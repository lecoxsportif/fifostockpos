import { TABLE_PAGE_SIZE } from "../constants";
import { read } from "../data/server";
import { ApiFail, badResponse } from "../data/types";
import {
  orderParam,
  pageCount,
  totalOf,
  type TableSpec,
  type TableState,
} from "./params";

export interface Paged<T> {
  rows: T[];
  total: number;
  /** The page the rows are of: the last one when the asked page was beyond it */
  page: number;
}

const COUNT = { Prefer: "count=exact" };

async function readPage(token: string, path: string, offset: number) {
  const r = await read(
    token,
    `${path}&limit=${TABLE_PAGE_SIZE}&offset=${offset}`,
    COUNT,
  );
  const total = totalOf(r.contentRange);
  if (total === null) throw badResponse();
  return { text: r.text, total };
}

/**
 * One page of a table, with the total. `path` holds the table, `select` and the filters; the
 * order, limit and offset are added here. A page beyond the last (a link kept after rows were
 * removed) answers the last page.
 */
export async function pagedRead<T>(
  token: string,
  path: string,
  spec: TableSpec,
  state: TableState,
  parse: (text: string) => T[],
): Promise<Paged<T>> {
  const ordered = `${path}&${orderParam(spec, state)}`;
  let page = state.page;
  try {
    const r = await readPage(token, ordered, (page - 1) * TABLE_PAGE_SIZE);
    return { rows: parse(r.text), total: r.total, page };
  } catch (e) {
    if (!(e instanceof ApiFail) || e.fail.code !== "PGRST103") throw e;
  }
  // The page is beyond the last: count with one row, then read the last page
  const probe = await readPage(token, ordered, 0);
  page = Math.min(page, pageCount(probe.total));
  if (probe.total === 0) return { rows: [], total: 0, page: 1 };
  const r = await readPage(token, ordered, (page - 1) * TABLE_PAGE_SIZE);
  return { rows: parse(r.text), total: r.total, page };
}
