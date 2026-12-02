import { useEffect, useState } from "react";
import { Text } from "react-native";
import { useDataLayer } from "../auth/provider";
import { Alert, styles } from "../auth/ui";
import type { SaleRejection } from "../db/data-layer";

export const NOT_ACCEPTED_TEXT =
  "This sale was not accepted by the server. Ask an Admin.";
export const PART_ACCEPTED_TEXT =
  "Only part of this sale was accepted by the server. Ask an Admin.";
export const NO_REFUND_TEXT = "Refunds are not possible for this sale.";
export const CLOCK_BEHIND_TEXT =
  "The date or time on this phone is earlier than when this shift was opened. Fix the date and time in Settings, then try again.";

export const rejectionText = (r: SaleRejection) =>
  r === "not_accepted" ? NOT_ACCEPTED_TEXT : PART_ACCEPTED_TEXT;

export const countText = (n: number) =>
  `${n} ${n === 1 ? "sale was" : "sales were"} not accepted by the server. Ask an Admin.`;

/**
 * Live map of sale id to rejection for one shift, derived from the local database.
 * `null` until known, and when there is no layer or the watch fails: callers then
 * show nothing, never a wrong `not accepted`.
 */
export function useRejectedSales(
  shiftId: string | null,
): Map<string, SaleRejection> | null {
  const layer = useDataLayer();
  const [map, setMap] = useState<Map<string, SaleRejection> | null>(null);
  useEffect(() => {
    setMap(null);
    if (!layer || !shiftId) return;
    try {
      return layer.sales.watchRejectedForShift(
        shiftId,
        (rows) => setMap(new Map(rows.map((r) => [r.saleId, r.rejection]))),
        () => setMap(null),
      );
    } catch {
      return;
    }
  }, [layer, shiftId]);
  return map;
}

/** Live rejection state of one sale; null when none or unknown. */
export function useSaleRejection(saleId: string): SaleRejection | null {
  const layer = useDataLayer();
  const [state, setState] = useState<SaleRejection | null>(null);
  useEffect(() => {
    setState(null);
    if (!layer) return;
    try {
      return layer.sales.watchRejection(
        saleId,
        (next) => setState(next),
        () => setState(null),
      );
    } catch {
      return;
    }
  }, [layer, saleId]);
  return state;
}

/** The count notice; no money, and nothing at 0. */
export function RejectedCountNotice({ shiftId }: { shiftId: string | null }) {
  const rejected = useRejectedSales(shiftId);
  if (!rejected || rejected.size === 0) return null;
  return <Alert>{countText(rejected.size)}</Alert>;
}

export function RejectionText({ rejection }: { rejection: SaleRejection }) {
  return <Text style={styles.sub}>{rejectionText(rejection)}</Text>;
}
