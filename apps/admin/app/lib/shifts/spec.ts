import type { TableSpec } from "../table/params";

export const SHIFTS_SPEC: TableSpec = {
  sorts: {
    cashier: { columns: ["cashier_id"] },
    opened: { columns: ["opened_at"] },
    closed: { columns: ["closed_at"] },
    float: { columns: ["opening_float"] },
    expected: { columns: ["expected_cash"] },
    counted: { columns: ["counted_cash"] },
    variance: { columns: ["cash_variance"] },
    card: { columns: ["card_total"] },
    mobile: { columns: ["mobile_money_total"] },
  },
  defaultSort: "opened",
  defaultDir: "desc",
};

export const SHIFTS_FILTERS = ["cashier", "from", "to"] as const;

/** The sales and refunds of one shift are sortable by time only. */
export const SHIFT_LINES_SPEC: TableSpec = {
  sorts: { time: { columns: ["device_time"] } },
  defaultSort: "time",
  defaultDir: "asc",
};
