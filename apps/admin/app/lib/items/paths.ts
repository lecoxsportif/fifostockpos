const COLUMNS =
  "id,name,barcode,unit,reorder_threshold,target_stock,active,created_by";
const SELECT = `${COLUMNS},creator:profiles!created_by(role)`;
const SELECT_BUYER = `${COLUMNS},creator:profiles!created_by!inner(role)`;

export type StatusFilter = "all" | "active" | "inactive";

export interface ListQuery {
  search: string;
  status: StatusFilter;
  buyer: boolean;
}

const BS = "\\";

/**
 * The value after `or=` for a search: LIKE-escape (`\`, `%`, `_`), then quote-escape (`\`, `"`),
 * then `encodeURIComponent`. Verified on the local stack (#38).
 */
export function encodeSearch(text: string): string {
  const like = text
    .split(BS)
    .join(BS + BS)
    .split("%")
    .join(`${BS}%`)
    .split("_")
    .join(`${BS}_`);
  const quoted = like
    .split(BS)
    .join(BS + BS)
    .split('"')
    .join(`${BS}"`);
  return encodeURIComponent(
    `(name.ilike."*${quoted}*",barcode.ilike."*${quoted}*")`,
  );
}

/**
 * The table, select and filters of the item list. The order, limit and offset are added by
 * `pagedRead`. `search` is used as given (the caller trims).
 */
export function listPath(q: ListQuery): string {
  let path = `items?select=${q.buyer ? SELECT_BUYER : SELECT}`;
  if (q.status === "active") path += "&active=eq.true";
  if (q.status === "inactive") path += "&active=eq.false";
  if (q.buyer) path += "&creator.role=eq.buyer";
  if (q.search !== "") path += `&or=${encodeSearch(q.search)}`;
  return path;
}

export const itemPath = (id: string) =>
  `items?select=id,name,barcode,unit,reorder_threshold,target_stock,active,merged_into&id=eq.${id}`;
export const patchPath = (id: string) => `items?id=eq.${id}`;
export const barcodeLookupPath = (barcode: string) =>
  `items?select=id,name&barcode=eq.${encodeURIComponent(barcode)}&limit=1`;
export const idLookupPath = (id: string) => `items?select=id,name&id=eq.${id}`;
export const stockPath = (id: string) =>
  `inventory_batches?select=quantity_remaining&item_id=eq.${id}&approved_at=not.is.null&quantity_remaining=gt.0`;
