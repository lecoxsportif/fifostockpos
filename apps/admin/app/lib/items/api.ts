import { insert, isUuid, patch, read } from "../data/server";
import { badInput, badResponse } from "../data/types";
import { TABLE_SEARCH_MAX } from "../constants";
import { parseTableState } from "../table/params";
import { pagedRead, type Paged } from "../table/server";
import {
  barcodeLookupPath,
  idLookupPath,
  itemPath,
  listPath,
  patchPath,
  stockPath,
  type StatusFilter,
} from "./paths";
import {
  parseItemRows,
  parseLookup,
  parseStoredItem,
  type ItemRow,
} from "./rows";
import { ITEMS_SPEC } from "./spec";
import { sumStock } from "./stock";
import type { StoredItem } from "./validate";

/** One page of items; the query comes from the browser, so every part is checked. */
export async function listItems(
  token: string,
  query: URLSearchParams,
): Promise<Paged<ItemRow>> {
  const status = query.get("status");
  const search = (query.get("q") ?? "").trim().slice(0, TABLE_SEARCH_MAX);
  const filter = {
    search,
    status: (status === "active" || status === "inactive"
      ? status
      : "all") as StatusFilter,
    buyer: query.get("buyer") === "1",
  };
  return pagedRead(
    token,
    listPath(filter),
    ITEMS_SPEC,
    parseTableState(query, ITEMS_SPEC),
    parseItemRows,
  );
}

export async function getItem(
  token: string,
  id: string,
): Promise<{ item: StoredItem | null }> {
  if (!isUuid(id)) return { item: null };
  return { item: parseStoredItem((await read(token, itemPath(id))).text) };
}

export async function itemStock(
  token: string,
  id: string,
): Promise<{ total: number }> {
  if (!isUuid(id)) throw badInput();
  return { total: sumStock((await read(token, stockPath(id))).text) };
}

/** The item with this barcode or id, for the duplicate-barcode message. */
export async function lookupItem(
  token: string,
  query: URLSearchParams,
): Promise<{ item: { id: string; name: string } | null }> {
  const barcode = query.get("barcode");
  const id = query.get("id");
  if (barcode !== null && barcode !== "")
    return {
      item: parseLookup((await read(token, barcodeLookupPath(barcode))).text),
    };
  if (id !== null && isUuid(id))
    return { item: parseLookup((await read(token, idLookupPath(id))).text) };
  throw badInput();
}

const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isText = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

/** `POST items`: only the known fields are passed on; `created_by` is never sent. */
export async function createItem(
  token: string,
  body: Record<string, unknown> | null,
): Promise<{ item: StoredItem }> {
  if (
    !body ||
    !isUuid(body.id) ||
    !isText(body.name) ||
    !isText(body.unit) ||
    !isCount(body.reorder_threshold) ||
    !isCount(body.target_stock) ||
    (body.barcode !== undefined && !isText(body.barcode))
  )
    throw badInput();
  const row = {
    id: body.id,
    name: body.name,
    unit: body.unit,
    ...(body.barcode === undefined ? {} : { barcode: body.barcode }),
    reorder_threshold: body.reorder_threshold,
    target_stock: body.target_stock,
    active: true,
  };
  const item = parseStoredItem((await insert(token, "items", row)).text);
  if (item === null) throw badResponse();
  return { item };
}

/** `PATCH items`: only the fields the form can change. `null`: the item is gone. */
export async function updateItem(
  token: string,
  id: string,
  body: Record<string, unknown> | null,
): Promise<{ item: StoredItem | null }> {
  if (!isUuid(id) || !body) throw badInput();
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(body)) {
    if ((k === "name" || k === "unit") && isText(v)) out[k] = v;
    else if (k === "barcode" && (v === null || isText(v))) out[k] = v;
    else if ((k === "reorder_threshold" || k === "target_stock") && isCount(v))
      out[k] = v;
    else if (k === "active" && typeof v === "boolean") out[k] = v;
    else throw badInput();
  }
  if (Object.keys(out).length === 0) throw badInput();
  return {
    item: parseStoredItem((await patch(token, patchPath(id), out)).text),
  };
}
