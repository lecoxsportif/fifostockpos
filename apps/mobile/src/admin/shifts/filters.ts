import type { ShiftFilters } from "./model";

export const DATE_FORMAT_ERROR = "Enter the date as YYYY-MM-DD";
export const DATE_ORDER_ERROR = "The end date is before the start date";

/** A real calendar day typed as `YYYY-MM-DD`. */
export function isRealDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
  );
}

export interface DateCheck {
  fromError: string | null;
  toError: string | null;
  /** The dates to apply (null: no bound); null when an error shows. */
  dates: { from: string | null; to: string | null } | null;
}

/** Validates the two typed dates; an empty field means no bound. */
export function checkDates(fromText: string, toText: string): DateCheck {
  const from = fromText.trim();
  const to = toText.trim();
  const fromError = from !== "" && !isRealDay(from) ? DATE_FORMAT_ERROR : null;
  let toError = to !== "" && !isRealDay(to) ? DATE_FORMAT_ERROR : null;
  if (!fromError && !toError && from !== "" && to !== "" && to < from)
    toError = DATE_ORDER_ERROR;
  return {
    fromError,
    toError,
    dates:
      fromError || toError
        ? null
        : { from: from === "" ? null : from, to: to === "" ? null : to },
  };
}

export const filterKey = (f: ShiftFilters) =>
  `${f.cashierId ?? ""}|${f.from ?? ""}|${f.to ?? ""}`;
