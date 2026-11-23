import type { TableSpec } from "../table/params";

/**
 * The columns of the item table. `Status` is stored as a boolean: ascending is `Active` first,
 * so its direction is flipped. `Created by` sorts on the embedded profile's role.
 */
export const ITEMS_SPEC: TableSpec = {
  sorts: {
    name: { columns: ["name"] },
    unit: { columns: ["unit"] },
    barcode: { columns: ["barcode"] },
    reorder: { columns: ["reorder_threshold"] },
    target: { columns: ["target_stock"] },
    status: { columns: ["active"], invert: true },
    creator: { columns: ["creator(role)"] },
  },
  defaultSort: "name",
  defaultDir: "asc",
};

export const ITEMS_FILTERS = ["q", "status", "buyer"] as const;
