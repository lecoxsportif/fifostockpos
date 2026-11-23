import { toCsv } from "../csv";
import { utcDate } from "./share-text";
import type { AlertRow, ShoppingRow } from "./lists";

export const lowStockCsv = (rows: readonly AlertRow[]) =>
  toCsv(
    ["name", "unit", "stock", "reorder_threshold"],
    rows.map((r) => [r.name, r.unit, r.totalStock, r.reorderThreshold]),
  );

export const shoppingCsv = (rows: readonly ShoppingRow[]) =>
  toCsv(
    ["name", "unit", "quantity_needed", "stock", "target"],
    rows.map((r) => [
      r.name,
      r.unit,
      r.quantityNeeded,
      r.totalStock,
      r.targetStock,
    ]),
  );

export const lowStockFile = (now: Date) => `low-stock-${utcDate(now)}.csv`;
export const shoppingFile = (now: Date) => `shopping-list-${utcDate(now)}.csv`;
