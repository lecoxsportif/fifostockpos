import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Alert, Button, styles as ui } from "../../auth/ui";
import { formatGhs } from "../../money/ghs";
import { AdminScreen } from "../AdminScreen";
import { Choice } from "../shifts/ShiftsScreen";
import {
  PERIODS,
  SORTS,
  barPercents,
  bucketLabel,
  chartLabel,
  checkRange,
  currentMonth,
  formatMargin,
  itemOversold,
  oversoldNotice,
  sortItems,
  type ItemRow,
  type Period,
  type Range,
  type Report,
  type ReportRow,
  type SortMode,
} from "./model";
import { useReport } from "./useReport";

/**
 * `/admin/reports`. The dates, period and sort live here, above `AdminScreen`, so they
 * survive the offline view and the same range loads again when the connection returns.
 * Every figure is the server's; nothing here adds, subtracts or averages.
 */
export function ReportsScreen() {
  const initial = useMemo(() => currentMonth(), []);
  const [fromText, setFromText] = useState(initial.from);
  const [toText, setToText] = useState(initial.to);
  // The last valid range: a typo never changes the report.
  const [range, setRange] = useState<Range>(initial);
  const [period, setPeriod] = useState<Period>("day");
  const [sort, setSort] = useState<SortMode>("default");
  const check = checkRange(fromText, toText);

  const type = (from: string, to: string) => {
    setFromText(from);
    setToText(to);
    const c = checkRange(from, to);
    const next = c.range;
    if (next) setRange((old) => (same(old, next) ? old : next));
  };

  const state = useReport(range, period);

  return (
    <AdminScreen title="Reports" onRefresh={state.reload}>
      <View style={styles.gap}>
        <Text style={ui.label}>Period</Text>
        <View style={styles.wrap} accessibilityRole="radiogroup">
          {PERIODS.map((p) => (
            <Choice
              key={p.value}
              label={p.label}
              selected={period === p.value}
              onPress={() => setPeriod(p.value)}
            />
          ))}
        </View>
        <Text style={ui.label}>From</Text>
        <TextInput
          accessibilityLabel="From"
          placeholder="YYYY-MM-DD"
          autoCapitalize="none"
          autoCorrect={false}
          value={fromText}
          onChangeText={(t) => type(t, toText)}
          style={ui.input}
        />
        {check.fromError ? (
          <Live>
            <Alert>{check.fromError}</Alert>
          </Live>
        ) : null}
        <Text style={ui.label}>To</Text>
        <TextInput
          accessibilityLabel="To"
          placeholder="YYYY-MM-DD"
          autoCapitalize="none"
          autoCorrect={false}
          value={toText}
          onChangeText={(t) => type(fromText, t)}
          style={ui.input}
        />
        {check.toError ? (
          <Live>
            <Alert>{check.toError}</Alert>
          </Live>
        ) : null}
      </View>
      {state.phase === "loading" ? (
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          <ActivityIndicator accessibilityLabel="Loading" />
          <Text>Loading...</Text>
        </View>
      ) : state.phase === "error" || !state.report ? (
        <View style={styles.gap}>
          <Live>
            <Alert>Could not load the report</Alert>
          </Live>
          <Button title="Try again" onPress={state.retry} />
        </View>
      ) : (
        <View style={styles.gap}>
          {state.refreshFailed ? (
            <Live>
              <Alert>Could not refresh. Showing the last report</Alert>
            </Live>
          ) : null}
          <Results
            report={state.report}
            period={period}
            sort={sort}
            onSort={setSort}
          />
        </View>
      )}
    </AdminScreen>
  );
}

/** Keeps the old object when nothing changed, so an equal range does not reload. */
function same(a: Range, b: Range): boolean {
  return a.from === b.from && a.to === b.to;
}

function Live({ children }: { children: React.ReactNode }) {
  return <View accessibilityLiveRegion="polite">{children}</View>;
}

function Results({
  report,
  period,
  sort,
  onSort,
}: {
  report: Report;
  period: Period;
  sort: SortMode;
  onSort: (s: SortMode) => void;
}) {
  const notice = oversoldNotice(report.totals.oversoldUnits);
  const empty = report.items.length === 0;
  return (
    <View style={styles.gap}>
      {notice ? (
        <Live>
          <Text style={styles.notice}>{notice}</Text>
        </Live>
      ) : null}
      <Totals row={report.totals} />
      {empty ? (
        <Live>
          <Text>no sales in this period</Text>
        </Live>
      ) : (
        <>
          <Chart chart={report.chart} period={period} />
          <Items items={report.items} sort={sort} onSort={onSort} />
        </>
      )}
    </View>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.line}>
      <Text style={styles.lineLabel}>{label}</Text>
      <Text style={styles.lineValue}>{value}</Text>
    </View>
  );
}

function Totals({ row }: { row: ReportRow }) {
  return (
    <View testID="report-totals" style={styles.card}>
      <Text style={styles.heading}>Totals</Text>
      <Line label="Revenue" value={formatGhs(row.revenue)} />
      <Line label="Refunds" value={formatGhs(row.refunds)} />
      <Line label="COGS" value={formatGhs(row.cogs)} />
      <Line label="Gross profit" value={formatGhs(row.grossProfit)} />
      <Line label="Margin" value={formatMargin(row.marginPercent)} />
      <Line label="Shrinkage" value={formatGhs(row.shrinkage)} />
      <Line
        label="Profit after shrinkage"
        value={formatGhs(row.profitAfterShrinkage)}
      />
      <Line label="Damaged" value={formatGhs(row.shrinkageDamaged)} />
      <Line label="Missing" value={formatGhs(row.shrinkageMissing)} />
      <Line label="Found" value={formatGhs(row.shrinkageFound)} />
      <Line label="Other" value={formatGhs(row.shrinkageOther)} />
      <Line label="Cash" value={formatGhs(row.cash)} />
      <Line label="Card" value={formatGhs(row.card)} />
      <Line label="Mobile Money" value={formatGhs(row.mobileMoney)} />
    </View>
  );
}

function Bar({
  label,
  value,
  percent,
}: {
  label: string;
  value: number;
  percent: number;
}) {
  return (
    <View style={styles.barRow}>
      <Text style={styles.barLabel}>{label}</Text>
      <View style={styles.track}>
        {percent > 0 ? (
          <View
            testID="bar"
            style={[
              styles.bar,
              { width: `${percent}%` },
              value < 0 && styles.barNegative,
            ]}
          />
        ) : null}
      </View>
      <Text style={styles.barValue}>{formatGhs(value)}</Text>
    </View>
  );
}

function Chart({ chart, period }: { chart: ReportRow[]; period: Period }) {
  const percents = useMemo(() => barPercents(chart), [chart]);
  return (
    <View testID="report-chart" style={styles.gap}>
      <Text style={styles.heading}>Over time</Text>
      {chart.map((r, i) => (
        <View
          key={`${r.periodStart}-${i}`}
          testID="chart-row"
          accessible
          accessibilityLabel={chartLabel(period, r)}
          style={styles.card}
        >
          <Text style={styles.bucket}>{bucketLabel(period, r)}</Text>
          <Bar
            label="Revenue"
            value={r.revenue}
            percent={(percents[i] as [number, number])[0]}
          />
          <Bar
            label="Gross profit"
            value={r.grossProfit}
            percent={(percents[i] as [number, number])[1]}
          />
          <Line label="Shrinkage" value={formatGhs(r.shrinkage)} />
          <Line
            label="Profit after shrinkage"
            value={formatGhs(r.profitAfterShrinkage)}
          />
        </View>
      ))}
      {period === "day" ? null : (
        <Text>
          Weeks and months at the edge of the range count only the days you
          chose
        </Text>
      )}
    </View>
  );
}

function Items({
  items,
  sort,
  onSort,
}: {
  items: ItemRow[];
  sort: SortMode;
  onSort: (s: SortMode) => void;
}) {
  const sorted = useMemo(() => sortItems(items, sort), [items, sort]);
  return (
    <View testID="report-items" style={styles.gap}>
      <Text style={styles.heading}>Items</Text>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        {SORTS.map((s) => (
          <Choice
            key={s.value}
            label={s.label}
            selected={sort === s.value}
            onPress={() => onSort(s.value)}
          />
        ))}
      </View>
      {sorted.map((i) => (
        <View key={i.id} testID={`item-${i.id}`} style={styles.card}>
          <Text style={styles.bucket}>{i.name}</Text>
          <Text>{i.unit}</Text>
          {i.active ? null : <Text style={styles.bucket}>Inactive</Text>}
          <Line label="Sold" value={String(i.quantitySold)} />
          <Line label="Revenue" value={formatGhs(i.revenue)} />
          <Line label="Gross profit" value={formatGhs(i.grossProfit)} />
          <Line label="Margin" value={formatMargin(i.marginPercent)} />
          <Line label="Shrinkage" value={formatGhs(i.shrinkage)} />
          <Line
            label="Profit after shrinkage"
            value={formatGhs(i.profitAfterShrinkage)}
          />
          {i.oversoldUnits > 0 ? (
            <Text>{itemOversold(i.oversoldUnits)}</Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  heading: { fontSize: 18, fontWeight: "700" },
  card: {
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    padding: 12,
    gap: 6,
  },
  notice: { fontSize: 16, fontWeight: "700" },
  bucket: { fontSize: 16, fontWeight: "600" },
  line: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  lineLabel: { fontSize: 16 },
  lineValue: { fontSize: 16, fontWeight: "600" },
  barRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  barLabel: { width: 90, fontSize: 14 },
  track: { flex: 1, height: 14 },
  bar: { height: 14, backgroundColor: "#222" },
  // Negative bars differ by a hatch-free outline as well as the value text starting with "-".
  barNegative: { backgroundColor: "#fff", borderWidth: 2, borderColor: "#222" },
  barValue: {
    fontSize: 14,
    fontWeight: "600",
    minWidth: 90,
    textAlign: "right",
  },
});
