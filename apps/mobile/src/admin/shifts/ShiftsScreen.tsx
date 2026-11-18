import { UuidSchema } from "@fifostockpos/shared";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Alert, Button, MIN_TOUCH, styles as ui } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { SHIFTS_PAGE_SIZE } from "../constants";
import { checkDates, filterKey } from "./filters";
import {
  CASHIERS_PATH,
  cashierLabel,
  parseCashiers,
  parseRows,
  shiftsPath,
  type Raw,
  type ShiftFilters,
} from "./model";
import { ShiftCard } from "./ShiftCard";
import { usePaged } from "./usePaged";

const isConnectionError = (e: unknown) =>
  e instanceof AdminApiError && (e.kind === "offline" || e.kind === "timeout");

/** A choice that is marked by words (a tick and bold text) as well as by colour. */
export function Choice({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.choice, selected && styles.choiceOn]}
    >
      <Text style={selected ? styles.choiceOnText : styles.choiceText}>
        {selected ? `✓ ${label}` : label}
      </Text>
    </Pressable>
  );
}

/**
 * `/admin/shifts`. The filters live here, above `AdminScreen`, so they survive the offline
 * view; the list under it loads again when the connection returns.
 */
export function ShiftsScreen() {
  const [cashierId, setCashierId] = useState<string | null>(null);
  const [fromText, setFromText] = useState("");
  const [toText, setToText] = useState("");
  // The last valid dates: a typo never changes the list.
  const [dates, setDates] = useState<{
    from: string | null;
    to: string | null;
  }>({ from: null, to: null });
  const check = checkDates(fromText, toText);

  const typeDates = (from: string, to: string) => {
    setFromText(from);
    setToText(to);
    const c = checkDates(from, to);
    if (c.dates) setDates(c.dates);
  };

  const filters = useMemo<ShiftFilters>(
    () => ({ cashierId, from: dates.from, to: dates.to }),
    [cashierId, dates.from, dates.to],
  );
  const anyFilter = cashierId !== null || fromText !== "" || toText !== "";

  return (
    <AdminScreen title="Shifts">
      <Filters
        cashierId={cashierId}
        onCashier={setCashierId}
        fromText={fromText}
        toText={toText}
        onFrom={(t) => typeDates(t, toText)}
        onTo={(t) => typeDates(fromText, t)}
        fromError={check.fromError}
        toError={check.toError}
        canClear={anyFilter}
        onClear={() => {
          setCashierId(null);
          setFromText("");
          setToText("");
          setDates({ from: null, to: null });
        }}
      />
      <ShiftList filters={filters} />
    </AdminScreen>
  );
}

function Filters(p: {
  cashierId: string | null;
  onCashier: (id: string | null) => void;
  fromText: string;
  toText: string;
  onFrom: (t: string) => void;
  onTo: (t: string) => void;
  fromError: string | null;
  toError: string | null;
  canClear: boolean;
  onClear: () => void;
}) {
  const { reportError } = useAdminConnection();
  const [cashiers, setCashiers] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    void (async () => {
      try {
        const res = await getAdminApi().request("GET", CASHIERS_PATH);
        const ids = parseCashiers(await res.text());
        if (live) setCashiers(ids);
      } catch (e) {
        if (!live) return;
        if (isConnectionError(e)) reportError(e);
        setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [attempt, reportError]);

  return (
    <View style={styles.gap}>
      <Text style={styles.heading}>Cashier</Text>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        <Choice
          label="All cashiers"
          selected={p.cashierId === null}
          onPress={() => p.onCashier(null)}
        />
        {cashiers.map((id) => (
          <Choice
            key={id}
            label={cashierLabel(id)}
            selected={p.cashierId === id}
            onPress={() => p.onCashier(id)}
          />
        ))}
      </View>
      {failed ? (
        <View style={styles.gap}>
          <Alert>Could not load cashiers</Alert>
          <Button
            title="Retry"
            secondary
            onPress={() => setAttempt((n) => n + 1)}
          />
        </View>
      ) : null}
      <Text style={styles.heading}>Date range</Text>
      <Text style={ui.label}>From</Text>
      <TextInput
        accessibilityLabel="From"
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        autoCorrect={false}
        value={p.fromText}
        onChangeText={p.onFrom}
        style={ui.input}
      />
      {p.fromError ? <Alert>{p.fromError}</Alert> : null}
      <Text style={ui.label}>To</Text>
      <TextInput
        accessibilityLabel="To"
        placeholder="YYYY-MM-DD"
        autoCapitalize="none"
        autoCorrect={false}
        value={p.toText}
        onChangeText={p.onTo}
        style={ui.input}
      />
      {p.toError ? <Alert>{p.toError}</Alert> : null}
      <Button
        title="Clear filters"
        secondary
        disabled={!p.canClear}
        onPress={p.onClear}
      />
    </View>
  );
}

function ShiftList({ filters }: { filters: ShiftFilters }) {
  const { reportError } = useAdminConnection();
  const paged = usePaged<Raw>({
    resetKey: filterKey(filters),
    pageSize: SHIFTS_PAGE_SIZE,
    reportError,
    keyOf: (r) => r.id,
    fetchPage: async (offset) => {
      const res = await getAdminApi().request(
        "GET",
        shiftsPath(filters, SHIFTS_PAGE_SIZE, offset),
      );
      return parseRows(await res.text());
    },
  });

  if (paged.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        <ActivityIndicator accessibilityLabel="Loading shifts" />
        <Text>Loading shifts...</Text>
      </View>
    );
  if (paged.phase === "error")
    return (
      <View style={styles.gap}>
        <Alert>Could not load shifts</Alert>
        <Button title="Retry" onPress={paged.retry} />
      </View>
    );
  return (
    <View style={styles.gap}>
      {paged.rows.length === 0 ? <Text>no shifts found</Text> : null}
      {paged.rows.map((row, i) => {
        const id =
          row.id !== null && UuidSchema.safeParse(row.id).success
            ? row.id
            : null;
        const card = (
          <ShiftCard
            testID={row.id === null ? `shift-row-${i}` : `shift-${row.id}`}
            data={row.data}
          />
        );
        return id === null ? (
          <View key={`row-${i}`}>{card}</View>
        ) : (
          <Pressable
            key={id}
            accessibilityRole="link"
            onPress={() => router.push(`/admin/shifts/${id}` as never)}
          >
            {card}
          </Pressable>
        );
      })}
      {paged.moreError ? <Alert>Could not load more shifts</Alert> : null}
      {paged.hasMore ? (
        <Button
          title={paged.loadingMore ? "Loading..." : "Load more"}
          disabled={paged.loadingMore}
          onPress={paged.loadMore}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  heading: { fontSize: 14, fontWeight: "600" },
  choice: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  choiceOn: { backgroundColor: "#222" },
  choiceText: { color: "#222", fontSize: 16, fontWeight: "600" },
  choiceOnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
});
