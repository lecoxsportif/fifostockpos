import { formatDateTime } from "../approvals/format";
import { badResponse } from "../data/types";
import type { FlagRow } from "./model";
import {
  asObject,
  count,
  methodLabel,
  money,
  UNAVAILABLE,
  varianceText,
} from "./summary";

const SALE_LINE =
  "id,quantity,charged_unit_price,items(name),sales(device_time)";

/** The read of the record a flag points at; null when the flag type has none. */
export function recordPath(flag: FlagRow): string | null {
  const id = encodeURIComponent(flag.referenceId);
  switch (flag.type) {
    case "price_variance":
    case "oversell":
      return `sale_lines?select=${SALE_LINE}&id=eq.${id}`;
    case "refund":
      return (
        "refunds?select=id,quantity,refund_method,reason," +
        `sale_lines(${SALE_LINE})&id=eq.${id}`
      );
    case "cash_variance":
      return (
        "shifts?select=id,opened_at,closed_at,expected_cash,counted_cash," +
        `cash_variance,card_total,mobile_money_total&id=eq.${id}`
      );
    case "photo_suspect":
      return (
        "purchase_submissions?select=id,quantity,unit_cost,status,photo_path," +
        `items(name)&id=eq.${id}`
      );
    default:
      return null;
  }
}

export interface RecordView {
  /** `Label: value`, in display order. */
  lines: string[];
  /** Only for a photo_suspect record: the Storage path (null when it has none). */
  photoPath?: string | null;
  /** Only for a photo_suspect record: the item name, for the photo's alt text. */
  itemName?: string;
}

const bad = badResponse;

/** PostgREST sends an embedded to-one row as an object; accept a one-item array too. */
function one(v: unknown): Record<string, unknown> | null {
  if (Array.isArray(v)) return asObject(v[0]);
  return asObject(v);
}

const text = (v: unknown, fallback = UNAVAILABLE) =>
  typeof v === "string" && v !== "" ? v : fallback;
const when = (v: unknown) =>
  typeof v === "string" ? formatDateTime(v) : UNAVAILABLE;
const qty = (v: unknown) => {
  const n = count(v);
  return n === null ? UNAVAILABLE : String(n);
};
const cash = (v: unknown) => money(v) ?? UNAVAILABLE;

function saleLines(line: Record<string, unknown> | null): string[] {
  const l = line ?? {};
  return [
    `Item: ${text(one(l.items)?.name)}`,
    `Quantity: ${qty(l.quantity)}`,
    `Charged unit price: ${cash(l.charged_unit_price)}`,
    `Sold: ${when(one(l.sales)?.device_time)}`,
  ];
}

/** The rows of a record answer: the display lines of the first row, or null when there is none. */
export function parseRecord(flag: FlagRow, body: string): RecordView | null {
  let rows: unknown;
  try {
    rows = JSON.parse(body);
  } catch {
    throw bad();
  }
  if (!Array.isArray(rows)) throw bad();
  if (rows.length === 0) return null;
  const r = asObject(rows[0]);
  if (r === null) throw bad();
  switch (flag.type) {
    case "price_variance":
    case "oversell":
      return { lines: saleLines(r) };
    case "refund": {
      const sale = saleLines(one(r.sale_lines));
      return {
        lines: [
          `Item: ${text(one(one(r.sale_lines)?.items)?.name)}`,
          `Quantity refunded: ${qty(r.quantity)}`,
          `Refund method: ${methodLabel(r.refund_method) ?? UNAVAILABLE}`,
          `Reason: ${text(r.reason)}`,
          "Sale line",
          ...sale.slice(1),
        ],
      };
    }
    case "cash_variance":
      return {
        lines: [
          `Opened: ${when(r.opened_at)}`,
          `Closed: ${typeof r.closed_at === "string" ? when(r.closed_at) : "not closed"}`,
          `Expected cash: ${cash(r.expected_cash)}`,
          `Counted cash: ${cash(r.counted_cash)}`,
          `Variance: ${varianceText(r.cash_variance) ?? UNAVAILABLE}`,
          `Card total: ${cash(r.card_total)}`,
          `Mobile money total: ${cash(r.mobile_money_total)}`,
        ],
      };
    case "photo_suspect":
      return {
        lines: [
          `Item: ${text(one(r.items)?.name)}`,
          `Quantity: ${qty(r.quantity)}`,
          `Unit cost: ${cash(r.unit_cost)}`,
          `Status: ${text(r.status)}`,
        ],
        itemName: text(one(r.items)?.name, "item"),
        photoPath:
          typeof r.photo_path === "string" && r.photo_path !== ""
            ? r.photo_path
            : null,
      };
    default:
      return { lines: [] };
  }
}
