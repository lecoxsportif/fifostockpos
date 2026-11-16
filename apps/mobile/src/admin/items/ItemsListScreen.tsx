import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, MIN_TOUCH, styles as ui } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { ITEMS_SEARCH_DEBOUNCE_MS, ITEMS_SEARCH_MAX } from "../constants";
import { failureDetail as detail, mapItemError } from "./errors";
import { takeFlash } from "./flash";
import {
  buildListPath,
  EMPTY_QUERY,
  type ListQuery,
  type StatusFilter,
} from "./paths";
import { countLine, parseItemRows, parseTotal, type ItemRow } from "./rows";

interface Data {
  rows: ItemRow[];
  total: number;
}

const STATUSES: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

const sameQuery = (a: ListQuery, b: ListQuery) =>
  a.search === b.search && a.status === b.status && a.buyer === b.buyer;

/**
 * `/admin/items`. Search, filters and the loaded rows live here, above `AdminScreen`, so they
 * survive the offline view.
 */
export function ItemsListScreen() {
  const { status, reportError } = useAdminConnection();
  const [searchText, setSearchText] = useState("");
  const [query, setQuery] = useState<ListQuery>(EMPTY_QUERY);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ detail: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<{ detail: string | null } | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);

  const queryRef = useRef(query);
  const dataRef = useRef<Data | null>(null);
  const generation = useRef(0);
  const moreRunning = useRef(false);
  const mounted = useRef(true);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusRef = useRef(status);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  const commit = (next: Data | null) => {
    dataRef.current = next;
    setData(next);
  };

  /** Page one of `q`. The newest call wins: an older answer is dropped. */
  const loadFirst = useCallback(async (q: ListQuery) => {
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    setMoreError(null);
    try {
      const res = await getAdminApi().request("GET", buildListPath(q, 0), {
        headers: { Prefer: "count=exact" },
      });
      const text = await res.text();
      const total = parseTotal(res.headers.get("Content-Range"));
      const rows = parseItemRows(text);
      if (!mounted.current || mine !== generation.current) return;
      commit({ rows: dedupe(rows), total });
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      if (mapItemError(e, false).connection) reportRef.current(e);
      setError({ detail: detail(e) });
    } finally {
      if (mounted.current && mine === generation.current) setLoading(false);
    }
  }, []);
  const loadFirstRef = useRef(loadFirst);
  loadFirstRef.current = loadFirst;

  const loadMore = async () => {
    const current = dataRef.current;
    // A ref, not state: two presses in the same frame send one request.
    if (moreRunning.current || !current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(null);
    const mine = generation.current;
    const q = queryRef.current;
    try {
      const res = await getAdminApi().request(
        "GET",
        buildListPath(q, current.rows.length),
        { headers: { Prefer: "count=exact" } },
      );
      const text = await res.text();
      const total = parseTotal(res.headers.get("Content-Range"));
      const rows = parseItemRows(text);
      if (!mounted.current || mine !== generation.current) return;
      const have = dataRef.current?.rows ?? [];
      commit({ rows: dedupe([...have, ...rows]), total });
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      if (e instanceof AdminApiError && e.code === "PGRST103") {
        // The list shrank below the offset: hide the button and start again.
        commit({ rows: current.rows, total: current.rows.length });
        void loadFirstRef.current(queryRef.current);
        return;
      }
      if (mapItemError(e, false).connection) reportRef.current(e);
      setMoreError({ detail: detail(e) });
    } finally {
      moreRunning.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  };

  const apply = (next: ListQuery) => {
    if (sameQuery(next, queryRef.current)) return;
    queryRef.current = next;
    setQuery(next);
    commit(null);
    void loadFirst(next);
  };

  const onSearch = (raw: string) => {
    const text = raw.slice(0, ITEMS_SEARCH_MAX);
    setSearchText(text);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = null;
    const search = text.trim();
    if (search === "") {
      apply({ ...queryRef.current, search: "" });
      return;
    }
    debounce.current = setTimeout(() => {
      debounce.current = null;
      apply({ ...queryRef.current, search });
    }, ITEMS_SEARCH_DEBOUNCE_MS);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, []);

  // Every time the screen gains focus (also the first time) while online.
  useFocusEffect(
    useCallback(() => {
      const flash = takeFlash();
      if (flash !== null) setNotice(flash);
      if (statusRef.current === "online")
        void loadFirstRef.current(queryRef.current);
    }, []),
  );

  // The connection came back: ask for page one again.
  useEffect(() => {
    const before = statusRef.current;
    statusRef.current = status;
    if (before === "offline" && status === "online")
      void loadFirstRef.current(queryRef.current);
  }, [status]);

  const failed = error !== null;
  const more = data !== null && data.rows.length < data.total;
  const filtered = query.search !== "" || query.status !== "all" || query.buyer;

  return (
    <AdminScreen title="Items">
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {notice === null ? null : (
          <View style={styles.result}>
            <Text style={styles.resultText}>{notice}</Text>
            <Button title="Dismiss" secondary onPress={() => setNotice(null)} />
          </View>
        )}
      </View>
      <Button
        title="New item"
        onPress={() => router.push("/admin/items/new" as never)}
      />
      <TextInput
        accessibilityLabel="Search items"
        placeholder="Name or barcode"
        maxLength={ITEMS_SEARCH_MAX}
        value={searchText}
        onChangeText={onSearch}
        autoCapitalize="none"
        autoCorrect={false}
        style={ui.input}
      />
      <View style={styles.statusRow}>
        {STATUSES.map((s) => (
          <Pressable
            key={s.value}
            accessibilityRole="button"
            accessibilityLabel={s.label}
            accessibilityState={{ selected: query.status === s.value }}
            onPress={() => apply({ ...queryRef.current, status: s.value })}
            style={[
              styles.toggle,
              styles.statusButton,
              query.status === s.value && styles.toggleOn,
            ]}
          >
            <Text
              style={
                query.status === s.value
                  ? styles.toggleOnText
                  : styles.toggleText
              }
            >
              {s.label}
            </Text>
          </Pressable>
        ))}
      </View>
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel="Created by buyers"
        accessibilityState={{ checked: query.buyer }}
        onPress={() => apply({ ...queryRef.current, buyer: !query.buyer })}
        style={[styles.toggle, query.buyer && styles.toggleOn]}
      >
        <Text style={query.buyer ? styles.toggleOnText : styles.toggleText}>
          Created by buyers
        </Text>
        <Text style={query.buyer ? styles.toggleOnText : styles.toggleText}>
          {query.buyer ? "On" : "Off"}
        </Text>
      </Pressable>

      {data !== null ? (
        <Text>{countLine(data.rows.length, data.total)}</Text>
      ) : null}
      {data === null && loading ? <Text>Loading...</Text> : null}
      {failed ? (
        <View style={styles.gap}>
          <Alert>Could not load items</Alert>
          {error.detail ? <Alert>{error.detail}</Alert> : null}
          <Button title="Try again" onPress={() => void loadFirst(query)} />
        </View>
      ) : null}
      {data !== null && data.rows.length === 0 ? (
        <Text>{filtered ? "No items match" : "No items yet"}</Text>
      ) : null}
      {data?.rows.map((row) => (
        <Pressable
          key={row.id}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${row.name}`}
          onPress={() => router.push(`/admin/items/${row.id}` as never)}
          style={styles.row}
        >
          <Text style={styles.name}>{row.name}</Text>
          <Text>{`Unit: ${row.unit}`}</Text>
          <Text>{`Barcode: ${row.barcode ?? "none"}`}</Text>
          <Text>{`Reorder at: ${row.reorderThreshold}`}</Text>
          <Text>{`Target: ${row.targetStock}`}</Text>
          {row.active ? null : <Text style={styles.tag}>Inactive</Text>}
          {row.createdByBuyer ? (
            <Text style={styles.tag}>Created by a buyer</Text>
          ) : null}
        </Pressable>
      ))}
      {moreError ? (
        <View style={styles.gap}>
          <Alert>Could not load more items</Alert>
          {moreError.detail ? <Alert>{moreError.detail}</Alert> : null}
        </View>
      ) : null}
      {more ? (
        <Button
          title={loadingMore ? "Loading..." : "Load more"}
          disabled={loadingMore}
          onPress={() => void loadMore()}
        />
      ) : null}
    </AdminScreen>
  );
}

/** First occurrence wins: an item can move between pages while another Admin edits. */
function dedupe(rows: ItemRow[]): ItemRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  statusRow: { flexDirection: "row", gap: 8 },
  toggle: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  statusButton: { flex: 1 },
  toggleOn: { backgroundColor: "#222" },
  toggleText: { color: "#222", fontSize: 16, fontWeight: "600" },
  toggleOnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  row: {
    minHeight: MIN_TOUCH,
    gap: 4,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  name: { fontSize: 18, fontWeight: "700" },
  tag: {
    alignSelf: "flex-start",
    fontSize: 13,
    fontWeight: "700",
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 4,
    paddingHorizontal: 6,
  },
  result: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  resultText: { fontSize: 16, fontWeight: "600" },
});
