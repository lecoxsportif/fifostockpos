import { UuidSchema } from "@fifostockpos/shared";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { uuidV4 } from "../../components/LiveCamera/uuid";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { LIVE_BATCH_CAP } from "../constants";
import { failureDetail, mapItemError } from "../items/errors";
import { parseTotal } from "../items/rows";
import { AdjustForm, type FormState } from "./AdjustForm";
import { BatchCard, signed } from "./BatchCard";
import { validateAdjustment } from "./change";
import { mapAdjustError } from "./errors";
import { computePreview } from "./preview";
import {
  ADJUST_PATH,
  depletedBatchesPath,
  itemPath,
  liveBatchesPath,
} from "./paths";
import {
  batchLabel,
  depletedCountLine,
  parseBatches,
  parseStockItem,
  type Batch,
  type StockItem,
} from "./rows";

const TITLE = "Batches";
const PREFER = { Prefer: "count=exact" };
const CHANGED = "The batch changed. Check the numbers again";

interface Data {
  item: StockItem;
  live: Batch[];
  depleted: { rows: Batch[]; total: number };
}

/** `/admin/stock/<id>`: a UUID that is not one never reaches the server. */
export function StockScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!UuidSchema.safeParse(id).success)
    return (
      <AdminScreen title={TITLE}>
        <Text>Item not found</Text>
      </AdminScreen>
    );
  return <BatchesView id={id} />;
}

/** First occurrence wins: a batch can move between pages while a sale or an adjustment runs. */
function dedupe(rows: Batch[]): Batch[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

/**
 * After a reload: the form closes when its batch is gone, and a preview whose batch changed
 * goes back to the fields (the errors are then recomputed on the new numbers).
 */
function reconcile(f: FormState | null, batches: Batch[]): FormState | null {
  if (!f) return f;
  const batch = batches.find((b) => b.id === f.batchId);
  if (!batch) return null;
  if (
    f.step === "preview" &&
    !f.unknown &&
    f.snapshot &&
    (f.snapshot.remaining !== batch.quantityRemaining ||
      f.snapshot.status !== batch.status)
  )
    return { ...f, step: "fields", submitted: true, notice: CHANGED };
  return f;
}

function BatchesView({ id }: { id: string }) {
  const { status, reportError } = useAdminConnection();
  const [data, setData] = useState<Data | null>(null);
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ detail: string | null } | null>(
    null,
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [topErrors, setTopErrors] = useState<string[]>([]);

  const dataRef = useRef<Data | null>(null);
  const generation = useRef(0);
  const busyRef = useRef(false);
  const moreRunning = useRef(false);
  const mounted = useRef(true);
  const statusRef = useRef(status);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;
  const formRef = useRef<FormState | null>(null);
  formRef.current = form;

  const commit = (next: Data | null) => {
    dataRef.current = next;
    setData(next);
  };

  const connectionCheck = (e: unknown) => {
    if (mapItemError(e, false).connection) reportRef.current(e);
  };

  /** The three requests together; the newest call wins. */
  const load = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    setLoadError(null);
    setMoreError(false);
    try {
      const api = getAdminApi();
      const [itemRes, liveRes, depRes] = await Promise.all([
        api.request("GET", itemPath(id)),
        api.request("GET", liveBatchesPath(id)),
        api.request("GET", depletedBatchesPath(id, 0), { headers: PREFER }),
      ]);
      const item = parseStockItem(await itemRes.text());
      const live = parseBatches(await liveRes.text());
      const depletedText = await depRes.text();
      const total = parseTotal(depRes.headers.get("Content-Range"));
      const depleted = parseBatches(depletedText);
      if (!mounted.current || mine !== generation.current) return;
      if (item === null) {
        setMissing(true);
        commit(null);
        setForm(null);
        return;
      }
      setMissing(false);
      const next: Data = {
        item,
        live: dedupe(live),
        depleted: { rows: dedupe(depleted), total },
      };
      commit(next);
      setForm((f) => reconcile(f, [...next.live, ...next.depleted.rows]));
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      connectionCheck(e);
      setLoadError({ detail: failureDetail(e) });
    } finally {
      if (mounted.current && mine === generation.current) setLoading(false);
    }
  }, [id]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // On open and every time the screen gains focus, while online. No polling (Realtime is #165).
  useFocusEffect(
    useCallback(() => {
      if (statusRef.current === "online") void loadRef.current();
    }, []),
  );

  // The connection came back: load again.
  useEffect(() => {
    const before = statusRef.current;
    statusRef.current = status;
    if (before === "offline" && status === "online") void loadRef.current();
  }, [status]);

  // ---- Load more ------------------------------------------------------------

  async function loadMore() {
    const current = dataRef.current;
    // A ref, not state: two presses in the same frame send one request.
    if (moreRunning.current || !current) return;
    moreRunning.current = true;
    setLoadingMore(true);
    setMoreError(false);
    const mine = generation.current;
    try {
      const res = await getAdminApi().request(
        "GET",
        depletedBatchesPath(id, current.depleted.rows.length),
        { headers: PREFER },
      );
      const text = await res.text();
      const total = parseTotal(res.headers.get("Content-Range"));
      const rows = parseBatches(text);
      if (!mounted.current || mine !== generation.current) return;
      const have = dataRef.current ?? current;
      commit({
        ...have,
        depleted: { rows: dedupe([...have.depleted.rows, ...rows]), total },
      });
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      if (e instanceof AdminApiError && e.code === "PGRST103") {
        // The list shrank below the offset: hide the button and read page one again.
        const have = dataRef.current ?? current;
        commit({
          ...have,
          depleted: {
            rows: have.depleted.rows,
            total: have.depleted.rows.length,
          },
        });
        try {
          const res = await getAdminApi().request(
            "GET",
            depletedBatchesPath(id, 0),
            { headers: PREFER },
          );
          const text = await res.text();
          const total = parseTotal(res.headers.get("Content-Range"));
          const rows = parseBatches(text);
          if (!mounted.current || mine !== generation.current) return;
          const latest = dataRef.current ?? have;
          commit({ ...latest, depleted: { rows: dedupe(rows), total } });
        } catch (e2) {
          if (!mounted.current || mine !== generation.current) return;
          connectionCheck(e2);
          setMoreError(true);
        }
        return;
      }
      connectionCheck(e);
      setMoreError(true);
    } finally {
      moreRunning.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  }

  // ---- The form -------------------------------------------------------------

  const clearMessages = () => {
    setSuccess(null);
    setTopErrors([]);
  };

  function openForm(batchId: string) {
    if (busyRef.current) return;
    clearMessages();
    setForm({
      batchId,
      category: null,
      change: "",
      reason: "",
      submitted: false,
      step: "fields",
      adjustmentId: uuidV4(),
      unknown: false,
      errors: [],
      notice: null,
      snapshot: null,
      value: null,
      preview: null,
    });
  }

  const patchForm = (patch: Partial<FormState>) =>
    setForm((f) => (f ? { ...f, ...patch, notice: null } : f));

  const allBatches = data ? [...data.live, ...data.depleted.rows] : [];
  const batchOf = (f: FormState | null) =>
    f ? allBatches.find((b) => b.id === f.batchId) : undefined;

  function review() {
    const f = formRef.current;
    const batch = batchOf(f);
    if (!f || !batch || busyRef.current) return;
    const checked = validateAdjustment(
      f,
      batch.quantityRemaining,
      batch.quantityPurchased,
    );
    if (Object.keys(checked.errors).length > 0 || checked.value === null) {
      setForm({ ...f, submitted: true, errors: [], notice: null });
      return;
    }
    setForm({
      ...f,
      submitted: true,
      step: "preview",
      errors: [],
      notice: null,
      snapshot: {
        remaining: batch.quantityRemaining,
        status: batch.status,
      },
      value: checked.value,
      preview: computePreview(allBatches, batch.id, checked.value),
    });
  }

  function cancel() {
    const f = formRef.current;
    if (!f || busyRef.current) return;
    setForm(null);
    if (f.unknown) void loadRef.current();
  }

  async function confirm() {
    const f = formRef.current;
    // A ref, not state: two presses in the same frame send one request.
    if (busyRef.current || !f || f.step !== "preview") return;
    if (f.category === null || f.value === null) return;
    busyRef.current = true;
    setBusy(true);
    clearMessages();
    try {
      await getAdminApi().request("POST", ADJUST_PATH, {
        body: {
          batch_id: f.batchId,
          quantity_change: f.value,
          category: f.category,
          reason: f.reason.trim(),
          adjustment_id: f.adjustmentId,
        },
      });
      if (!mounted.current) return;
      setForm(null);
      setSuccess(`Adjusted batch ${batchLabel(f.batchId)}: ${signed(f.value)}`);
      void loadRef.current();
    } catch (e) {
      if (!mounted.current) return;
      const mapped = mapAdjustError(e);
      if (mapped.connection) reportRef.current(e);
      switch (mapped.outcome) {
        case "keep":
          setForm((cur) => (cur ? { ...cur, errors: mapped.messages } : cur));
          break;
        case "unknown":
          setForm((cur) =>
            cur ? { ...cur, unknown: true, errors: mapped.messages } : cur,
          );
          break;
        case "close":
          setForm(null);
          setTopErrors(mapped.messages);
          void loadRef.current();
          break;
        case "fields":
          setForm((cur) =>
            cur
              ? {
                  ...cur,
                  step: "fields",
                  submitted: true,
                  errors: mapped.messages,
                }
              : cur,
          );
          void loadRef.current();
          break;
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // ---- Render ---------------------------------------------------------------

  const formBatch = batchOf(form);
  const renderCard = (b: Batch) => (
    <BatchCard
      key={b.id}
      batch={b}
      disabled={busy}
      onAdjust={() => openForm(b.id)}
    >
      {form && formBatch && form.batchId === b.id ? (
        <AdjustForm
          form={form}
          batch={b}
          busy={busy}
          onChange={patchForm}
          onReview={review}
          onEdit={() => patchForm({ step: "fields", errors: [] })}
          onCancel={cancel}
          onConfirm={() => void confirm()}
        />
      ) : null}
    </BatchCard>
  );

  const refreshButton = (
    <Button
      title={loading ? "Refreshing..." : "Refresh"}
      secondary
      disabled={loading || busy}
      onPress={() => {
        clearMessages();
        void load();
      }}
    />
  );

  let body;
  if (missing) body = <Text>Item not found</Text>;
  else if (data === null)
    body = loadError ? (
      <View style={styles.gap}>
        <Alert>Could not load the batches</Alert>
        {loadError.detail ? <Alert>{loadError.detail}</Alert> : null}
        <Button title="Try again" onPress={() => void load()} />
      </View>
    ) : (
      <Text>Loading...</Text>
    );
  else {
    const { item, live, depleted } = data;
    const none = live.length === 0 && depleted.total === 0;
    const more = depleted.rows.length < depleted.total;
    body = (
      <>
        <Text style={styles.itemLine}>{`${item.name} (${item.unit})`}</Text>
        {item.active ? null : <Text style={styles.tag}>Inactive</Text>}
        {refreshButton}
        {loadError ? (
          <View style={styles.gap}>
            <Alert>Could not load the batches</Alert>
            {loadError.detail ? <Alert>{loadError.detail}</Alert> : null}
          </View>
        ) : null}
        {none ? <Text>No batches yet</Text> : null}
        {!none && live.length === 0 ? <Text>No batches with stock</Text> : null}
        {live.map(renderCard)}
        {live.length >= LIVE_BATCH_CAP ? (
          <Text>{`Showing the first ${LIVE_BATCH_CAP} batches`}</Text>
        ) : null}
        {depleted.rows.length > 0 ? (
          <View style={styles.gap}>
            <Text accessibilityRole="header" style={styles.section}>
              Depleted batches
            </Text>
            <Text>
              {depletedCountLine(depleted.rows.length, depleted.total)}
            </Text>
            {depleted.rows.map(renderCard)}
          </View>
        ) : null}
        {moreError ? <Alert>Could not load more batches</Alert> : null}
        {more ? (
          <Button
            title={loadingMore ? "Loading..." : "Load more"}
            disabled={loadingMore}
            onPress={() => void loadMore()}
          />
        ) : null}
      </>
    );
  }

  return (
    <AdminScreen title={TITLE}>
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {success === null ? null : (
          <View style={styles.result}>
            <Text style={styles.resultText}>{success}</Text>
            <Button
              title="Dismiss"
              secondary
              onPress={() => setSuccess(null)}
            />
          </View>
        )}
      </View>
      {topErrors.map((m) => (
        <Alert key={m}>{m}</Alert>
      ))}
      {body}
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  itemLine: { fontSize: 18, fontWeight: "700" },
  section: { fontSize: 20, fontWeight: "700" },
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
