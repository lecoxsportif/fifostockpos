import { isUuid, read } from "../data/server";
import { badResponse } from "../data/types";
import { asObject } from "../flags/summary";
import { parseTableState } from "../table/params";
import { pagedRead, type Paged } from "../table/server";
import { isRealDay } from "./filters";
import {
  CASHIERS_PATH,
  nextShiftPath,
  parseCashiers,
  parseRows,
  refundsBase,
  salesBase,
  shiftPath,
  shiftsBase,
} from "./model";
import { SHIFTS_SPEC, SHIFT_LINES_SPEC } from "./spec";

/** A row as the page reads it: any object; the page shows `Details unavailable` for a bad value. */
export type RawRow = Record<string, unknown>;

const rowsOf = (text: string): RawRow[] => parseRows(text).map((r) => r.data);

/** One page of shifts from the view `admin_shifts`; the query comes from the browser. */
export async function listShifts(
  token: string,
  query: URLSearchParams,
): Promise<Paged<RawRow>> {
  const cashier = query.get("cashier");
  const from = query.get("from");
  const to = query.get("to");
  const filters = {
    cashierId: isUuid(cashier) ? cashier : null,
    from: from !== null && isRealDay(from) ? from : null,
    to: to !== null && isRealDay(to) ? to : null,
  };
  return pagedRead(
    token,
    shiftsBase(filters),
    SHIFTS_SPEC,
    parseTableState(query, SHIFTS_SPEC),
    rowsOf,
  );
}

/** The ids of every cashier, active or not. */
export async function listCashiers(token: string): Promise<{ rows: string[] }> {
  return { rows: parseCashiers((await read(token, CASHIERS_PATH)).text) };
}

export async function getShift(
  token: string,
  id: string,
): Promise<{ shift: RawRow | null }> {
  if (!isUuid(id)) return { shift: null };
  const rows = rowsOf((await read(token, shiftPath(id))).text);
  return { shift: rows[0] ?? null };
}

const EMPTY: Paged<RawRow> = { rows: [], total: 0, page: 1 };

export async function listSales(
  token: string,
  id: string,
  query: URLSearchParams,
): Promise<Paged<RawRow>> {
  if (!isUuid(id)) return EMPTY;
  return pagedRead(
    token,
    salesBase(id),
    SHIFT_LINES_SPEC,
    parseTableState(query, SHIFT_LINES_SPEC),
    rowsOf,
  );
}

/** The refunds of the shift: from its opening to the cashier's next shift (rule of #15). */
export async function listRefunds(
  token: string,
  id: string,
  query: URLSearchParams,
): Promise<Paged<RawRow>> {
  if (!isUuid(id)) return EMPTY;
  const shift = rowsOf((await read(token, shiftPath(id))).text)[0];
  if (!shift) return EMPTY;
  const cashier = shift.cashier_id;
  const opened = shift.opened_at;
  if (typeof cashier !== "string" || typeof opened !== "string")
    throw badResponse();
  const next = rowsOf(
    (await read(token, nextShiftPath(cashier, opened, id))).text,
  )[0];
  const at = asObject(next)?.opened_at;
  if (next && typeof at !== "string") throw badResponse();
  return pagedRead(
    token,
    refundsBase(cashier, opened, next ? (at as string) : null),
    SHIFT_LINES_SPEC,
    parseTableState(query, SHIFT_LINES_SPEC),
    rowsOf,
  );
}
