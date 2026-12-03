import { UuidSchema } from "@fifostockpos/shared";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { SHIFT_DETAIL_PAGE_SIZE } from "../constants";
import {
  nextShiftPath,
  parseRows,
  refundsPath,
  refundView,
  saleView,
  salesPath,
  shiftPath,
  type Raw,
  type Recalculated,
  type RefundView,
  type SaleView,
} from "./model";
import { Field, ShiftCard } from "./ShiftCard";
import { usePaged, type Paged } from "./usePaged";
import { useRecalculate } from "./useRecalculate";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

type ShiftState =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "missing" }
  | { phase: "ready"; shift: Raw };

/** `/admin/shifts/<id>`: an id that is not a UUID never reaches the server. */
export function ShiftDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!UuidSchema.safeParse(id).success)
    return (
      <AdminScreen title="Shift">
        <Text>This shift could not be found</Text>
      </AdminScreen>
    );
  return (
    <AdminScreen title="Shift">
      <ShiftBody id={id} />
    </AdminScreen>
  );
}

function ShiftBody({ id }: { id: string }) {
  const { reportError } = useAdminConnection();
  const [state, setState] = useState<ShiftState>({ phase: "loading" });
  const gen = useRef(0);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;
  // Bumped when a recalculation changed the totals: the lists read page 1 again.
  const [reloads, setReloads] = useState(0);

  const recalc = useRecalculate({
    shiftId: id,
    onChanged: (t: Recalculated) => {
      setState((cur) =>
        cur.phase === "ready"
          ? {
              phase: "ready",
              shift: {
                ...cur.shift,
                data: {
                  ...cur.shift.data,
                  expected_cash: t.expected_cash,
                  cash_variance: t.cash_variance,
                  card_total: t.card_total,
                  mobile_money_total: t.mobile_money_total,
                  // Marks the shift "Updated after close"; the screen shows no time.
                  recalculated_at: new Date().toISOString(),
                },
              },
            }
          : cur,
      );
      setReloads((n) => n + 1);
    },
  });

  const load = async () => {
    const mine = ++gen.current;
    try {
      const res = await getAdminApi().request("GET", shiftPath(id));
      const rows = parseRows(await res.text());
      if (mine !== gen.current) return;
      const shift = rows[0];
      setState(shift ? { phase: "ready", shift } : { phase: "missing" });
    } catch (e) {
      if (mine !== gen.current) return;
      if (isConnectionError(e)) reportRef.current(e);
      setState({ phase: "error" });
    }
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    setState({ phase: "loading" });
    setReloads(0);
    void loadRef.current();
    return () => {
      gen.current++;
    };
  }, [id]);

  if (state.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel="Loading shift" />
        <Text>Loading shift...</Text>
      </View>
    );
  if (state.phase === "error")
    return (
      <View style={styles.gap}>
        <Alert>Could not load the shift</Alert>
        <Button
          title="Retry"
          onPress={() => {
            setState({ phase: "loading" });
            void load();
          }}
        />
      </View>
    );
  if (state.phase === "missing")
    return <Text>This shift could not be found</Text>;
  return (
    <View style={styles.gap}>
      <ShiftCard testID="shift-detail" data={state.shift.data}>
        {state.shift.data.closed_at === null ? null : (
          <View style={styles.gap}>
            {recalc.outcome === "changed" ? (
              <Text accessibilityLiveRegion="polite">Totals updated</Text>
            ) : null}
            {recalc.outcome === "unchanged" ? (
              <Text accessibilityLiveRegion="polite">
                Totals are already up to date
              </Text>
            ) : null}
            {recalc.outcome === "failed" ? (
              <Alert>Could not recalculate this shift</Alert>
            ) : null}
            <Button
              title={
                recalc.busy
                  ? "Recalculating..."
                  : recalc.outcome === "failed"
                    ? "Retry"
                    : "Recalculate"
              }
              disabled={recalc.busy}
              onPress={recalc.run}
            />
          </View>
        )}
      </ShiftCard>
      <SalesSection shiftId={id} reloads={reloads} />
      <RefundsSection shift={state.shift} reloads={reloads} />
    </View>
  );
}

function Section<T>({
  title,
  noun,
  paged,
  empty,
  render,
}: {
  title: string;
  /** `sales` or `refunds`. */
  noun: string;
  paged: Paged<T>;
  empty: string;
  render: (row: T, index: number) => ReactNode;
}) {
  let body: ReactNode;
  if (paged.phase === "loading")
    body = (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel={`Loading ${noun}`} />
        <Text>{`Loading ${noun}...`}</Text>
      </View>
    );
  else if (paged.phase === "error")
    body = (
      <View style={styles.gap}>
        <Alert>{`Could not load ${noun}`}</Alert>
        <Button title="Retry" onPress={paged.retry} />
      </View>
    );
  else
    body = (
      <>
        {paged.rows.length === 0 ? <Text>{empty}</Text> : null}
        {paged.rows.map(render)}
        {paged.moreError ? (
          <Alert>{`Could not load more ${noun}`}</Alert>
        ) : null}
        {paged.hasMore ? (
          <Button
            title={paged.loadingMore ? "Loading..." : "Load more"}
            disabled={paged.loadingMore}
            onPress={paged.loadMore}
          />
        ) : null}
      </>
    );
  return (
    <View style={styles.gap}>
      <Text accessibilityRole="header" style={styles.section}>
        {title}
      </Text>
      {body}
    </View>
  );
}

function SalesSection({
  shiftId,
  reloads,
}: {
  shiftId: string;
  reloads: number;
}) {
  const { reportError } = useAdminConnection();
  const paged = usePaged<Raw>({
    resetKey: `${shiftId}#${reloads}`,
    pageSize: SHIFT_DETAIL_PAGE_SIZE,
    reportError,
    fetchPage: async (offset) => {
      const res = await getAdminApi().request(
        "GET",
        salesPath(shiftId, SHIFT_DETAIL_PAGE_SIZE, offset),
      );
      return parseRows(await res.text());
    },
  });
  return (
    <Section
      title="Sales"
      noun="sales"
      paged={paged}
      empty="No sales"
      render={(r, i) => (
        <SaleCard key={r.id ?? `row-${i}`} sale={saleView(r, i)} />
      )}
    />
  );
}

function SaleCard({ sale }: { sale: SaleView }) {
  return (
    <View testID={`sale-${sale.key}`} style={styles.card}>
      <Field label="Time" value={sale.time} />
      <Field label="Payment method" value={sale.method} />
      {sale.reference === null ? null : (
        <Field label="Payment reference" value={sale.reference} />
      )}
      {sale.lines === null ? (
        <Text>Lines not received yet</Text>
      ) : (
        sale.lines.map((line, i) => <Text key={i}>{line}</Text>)
      )}
    </View>
  );
}

function RefundsSection({ shift, reloads }: { shift: Raw; reloads: number }) {
  const { reportError } = useAdminConnection();
  const d = shift.data;
  const shiftId = shift.id ?? "";
  // The opened time of the cashier's next shift ends this shift's refunds (shift_totals, #15).
  const until = useRef<string | null | undefined>(undefined);
  const paged = usePaged<Raw>({
    resetKey: `${shiftId}#${reloads}`,
    pageSize: SHIFT_DETAIL_PAGE_SIZE,
    reportError,
    fetchPage: async (offset) => {
      const cashier = d.cashier_id;
      const opened = d.opened_at;
      if (typeof cashier !== "string" || typeof opened !== "string")
        throw new AdminApiError("bad_response");
      const api = getAdminApi();
      if (offset === 0 || until.current === undefined) {
        const next = await api.request(
          "GET",
          nextShiftPath(cashier, opened, shiftId),
        );
        const n = parseRows(await next.text())[0];
        const at = n?.data.opened_at;
        if (n && typeof at !== "string")
          throw new AdminApiError("bad_response");
        until.current = n ? (at as string) : null;
      }
      const res = await api.request(
        "GET",
        refundsPath(
          cashier,
          opened,
          until.current,
          SHIFT_DETAIL_PAGE_SIZE,
          offset,
        ),
      );
      return parseRows(await res.text());
    },
  });
  return (
    <Section
      title="Refunds"
      noun="refunds"
      paged={paged}
      empty="No refunds"
      render={(r, i) => (
        <RefundCard key={r.id ?? `row-${i}`} refund={refundView(r, i)} />
      )}
    />
  );
}

function RefundCard({ refund }: { refund: RefundView }) {
  return (
    <View testID={`refund-${refund.key}`} style={styles.card}>
      <Field label="Time" value={refund.time} />
      <Field label="Item" value={refund.item} />
      <Field label="Quantity refunded" value={refund.quantity} />
      <Field label="Refund method" value={refund.method} />
      <Field label="Reason" value={refund.reason} />
      <Field label="Refunded value" value={refund.value} />
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  section: { fontSize: 20, fontWeight: "700" },
  card: {
    gap: 6,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
});
