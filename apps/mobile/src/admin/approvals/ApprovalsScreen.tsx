import { useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Alert, Button, MIN_TOUCH, styles as ui } from "../../auth/ui";
import { formatGhs, parseGhs } from "../../money/ghs";
import { getAdminApi } from "../../runtime";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { REJECT_REASON_MAX } from "../constants";
import {
  barcodeLine,
  buyerLabel,
  capturedLine,
  flagLine,
  formatClock,
  isNewItem,
  itemLabel,
  mapActionError,
  modeLabel,
  quantityLine,
  submittedLine,
  totalPaidLine,
  unitCostLine,
  type ActionKind,
} from "./format";
import { computeMargin } from "./margin";
import { PhotoView, type PhotoUrlCache } from "./PhotoView";
import type { QueueRow } from "./queue";
import { useApprovalsQueue } from "./useApprovalsQueue";

/** What the Admin has typed on one card. Held above the offline view, in memory only. */
interface Draft {
  price: string;
  /** Show the price error even for an empty field (`Approve` was pressed). */
  priceTouched: boolean;
  rejectOpen: boolean;
  reason: string;
}

const EMPTY: Draft = {
  price: "",
  priceTouched: false,
  rejectOpen: false,
  reason: "",
};

const hasDraft = (d: Draft | undefined) =>
  d !== undefined && (d.price !== "" || d.rejectOpen);

const RPC: Record<ActionKind, string> = {
  approve: "approve_submission",
  reject: "reject_submission",
};

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  const rest = { ...map };
  delete rest[id];
  return rest;
}

/** `/admin/approvals`. The drafts live here, above `AdminScreen`, so they survive the offline view. */
export function ApprovalsScreen() {
  const { status, reportError, refresh: refreshBadge } = useAdminConnection();
  const [drafts, setDraftsState] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<Record<string, ActionKind>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const draftsRef = useRef(drafts);
  const photoCache = useRef<PhotoUrlCache>(new Map()).current;

  const patch = (id: string, change: Partial<Draft>) => {
    draftsRef.current = {
      ...draftsRef.current,
      [id]: { ...(draftsRef.current[id] ?? EMPTY), ...change },
    };
    setDraftsState(draftsRef.current);
  };
  const clearCard = (id: string) => {
    draftsRef.current = without(draftsRef.current, id);
    setDraftsState(draftsRef.current);
    setCardErrors((e) => without(e, id));
  };
  const setCardError = (id: string, message: string | null) =>
    setCardErrors((e) =>
      message === null ? without(e, id) : { ...e, [id]: message },
    );

  const queue = useApprovalsQueue({
    online: status === "online",
    reportError,
    onVanished: (rows) => {
      // A row the Admin had typed into that someone else actioned: say so.
      const touched = rows.filter((r) => hasDraft(draftsRef.current[r.id]));
      for (const r of rows) clearCard(r.id);
      const last = touched[touched.length - 1];
      if (last) setResult(`Already actioned: ${last.item.name}`);
    },
  });

  async function act(
    row: QueueRow,
    kind: ActionKind,
    body: Record<string, unknown>,
    done: string,
  ) {
    // A ref, not state: two presses in the same frame still send one request.
    if (!queue.begin(row.id)) return;
    setBusy((b) => ({ ...b, [row.id]: kind }));
    setCardError(row.id, null);
    try {
      await getAdminApi().request("POST", `rpc/${RPC[kind]}`, { body });
      queue.drop(row.id);
      clearCard(row.id);
      setResult(done);
      refreshBadge();
    } catch (e) {
      const outcome = mapActionError(e, kind);
      if (outcome.connection) reportError(e);
      if (outcome.remove) {
        queue.drop(row.id);
        clearCard(row.id);
        setResult(outcome.message);
        refreshBadge();
      } else {
        setCardError(row.id, outcome.message);
      }
    } finally {
      queue.end(row.id);
      setBusy((b) => without(b, row.id));
    }
  }

  const approve = (row: QueueRow) => {
    const parsed = parseGhs(
      (draftsRef.current[row.id] ?? EMPTY).price,
      "selling price",
    );
    if (!parsed.ok) {
      patch(row.id, { priceTouched: true });
      return;
    }
    void act(
      row,
      "approve",
      { submission_id: row.id, selling_price: parsed.pesewas },
      `Approved ${row.item.name} at ${formatGhs(parsed.pesewas)}`,
    );
  };

  const confirmReject = (row: QueueRow) => {
    const reason = (draftsRef.current[row.id] ?? EMPTY).reason.trim();
    if (reason === "") {
      setCardError(row.id, "Enter a reason");
      return;
    }
    void act(
      row,
      "reject",
      { submission_id: row.id, reason },
      `Rejected ${row.item.name}`,
    );
  };

  const count =
    queue.total > queue.rows.length
      ? `Showing the oldest ${queue.rows.length} of ${queue.total} waiting`
      : `${queue.total} waiting`;

  return (
    <AdminScreen title="Approvals">
      <View accessibilityLiveRegion="polite" style={styles.gap}>
        {result === null ? null : (
          <View style={styles.result}>
            <Text style={styles.resultText}>{result}</Text>
            <Button title="Dismiss" secondary onPress={() => setResult(null)} />
          </View>
        )}
      </View>
      {queue.phase === "loading" ? <Text>Loading...</Text> : null}
      {queue.phase === "error" ? (
        <View style={styles.gap}>
          <Alert>Could not load submissions</Alert>
          <Button title="Try again" onPress={queue.retry} />
        </View>
      ) : null}
      {queue.phase === "ready" ? (
        <View style={styles.gap}>
          {queue.rows.length === 0 && queue.total === 0 ? (
            <Text>nothing waiting</Text>
          ) : (
            <Text>{count}</Text>
          )}
          {queue.refreshFailed && queue.lastOk ? (
            <Alert>{`Could not refresh. Showing the list from ${formatClock(queue.lastOk)}.`}</Alert>
          ) : null}
          {queue.rows.map((row) => (
            <ApprovalCard
              key={row.id}
              row={row}
              draft={drafts[row.id] ?? EMPTY}
              busy={busy[row.id]}
              error={cardErrors[row.id]}
              cache={photoCache}
              reportError={reportError}
              onPrice={(price) => {
                setCardError(row.id, null);
                patch(row.id, { price });
              }}
              onApprove={() => approve(row)}
              onOpenReject={() => patch(row.id, { rejectOpen: true })}
              onReason={(reason) => {
                setCardError(row.id, null);
                patch(row.id, { reason });
              }}
              onConfirmReject={() => confirmReject(row)}
              onCancel={() => {
                setCardError(row.id, null);
                patch(row.id, { rejectOpen: false, reason: "" });
              }}
            />
          ))}
          {queue.lastOk ? (
            <Text>{`Updated ${formatClock(queue.lastOk)}`}</Text>
          ) : null}
        </View>
      ) : null}
    </AdminScreen>
  );
}

function ApprovalCard({
  row,
  draft,
  busy,
  error,
  cache,
  reportError,
  onPrice,
  onApprove,
  onOpenReject,
  onReason,
  onConfirmReject,
  onCancel,
}: {
  row: QueueRow;
  draft: Draft;
  busy: ActionKind | undefined;
  error: string | undefined;
  cache: PhotoUrlCache;
  reportError: (e: unknown) => void;
  onPrice: (text: string) => void;
  onApprove: () => void;
  onOpenReject: () => void;
  onReason: (text: string) => void;
  onConfirmReject: () => void;
  onCancel: () => void;
}) {
  const makola = row.mode === "makola";
  const parsed = parseGhs(draft.price, "selling price");
  const margin = parsed.ok ? computeMargin(row.unitCost, parsed.pesewas) : null;
  return (
    <View testID={`approval-${row.id}`} style={styles.card}>
      <Text style={ui.label}>{modeLabel(row.mode)}</Text>
      <Text numberOfLines={2} ellipsizeMode="tail">
        {buyerLabel(row.buyerId, row.buyerName)}
      </Text>
      <View style={styles.itemRow}>
        <Text style={styles.item}>
          {itemLabel(row.item.name, row.item.unit)}
        </Text>
        {isNewItem(row.item) ? (
          <Text style={styles.badge}>new item</Text>
        ) : null}
      </View>
      <Text>{quantityLine(row.quantity)}</Text>
      {makola && row.totalPaid !== null ? (
        <>
          <Text>{totalPaidLine(row.totalPaid)}</Text>
          <Text>{unitCostLine(row.unitCost, true)}</Text>
        </>
      ) : (
        <>
          <Text>{unitCostLine(row.unitCost, false)}</Text>
          <Text>{barcodeLine(row.item.barcode)}</Text>
        </>
      )}
      <Text>{submittedLine(row.createdAt)}</Text>
      <Text>{capturedLine(row.capturedAt)}</Text>
      {row.flag ? (
        <Text accessibilityRole="alert" style={styles.flag}>
          {flagLine(row.flag.details)}
        </Text>
      ) : null}
      {makola ? (
        <PhotoView
          submissionId={row.id}
          itemName={row.item.name}
          photoPath={row.photoPath}
          cache={cache}
          reportError={reportError}
        />
      ) : null}

      <Text style={ui.label}>Selling price (GHS)</Text>
      <TextInput
        accessibilityLabel="Selling price (GHS)"
        keyboardType="decimal-pad"
        value={draft.price}
        onChangeText={onPrice}
        editable={busy === undefined}
        style={ui.input}
      />
      {!parsed.ok && (draft.price.trim() !== "" || draft.priceTouched) ? (
        <Text accessibilityRole="alert" style={ui.fieldError}>
          {parsed.error}
        </Text>
      ) : null}
      {margin ? (
        <View>
          <Text>{margin.perUnit}</Text>
          <Text>{margin.percent}</Text>
          {margin.warning ? <Alert>{margin.warning}</Alert> : null}
        </View>
      ) : null}

      {draft.rejectOpen ? (
        <View style={styles.gap}>
          <Text style={ui.label}>Reason for rejecting</Text>
          <TextInput
            accessibilityLabel="Reason for rejecting"
            multiline
            maxLength={REJECT_REASON_MAX}
            value={draft.reason}
            onChangeText={onReason}
            editable={busy === undefined}
            style={[ui.input, styles.reason]}
          />
          <Button
            title="Confirm reject"
            disabled={busy !== undefined}
            onPress={onConfirmReject}
          />
          <Button
            title="Cancel"
            secondary
            disabled={busy !== undefined}
            onPress={onCancel}
          />
        </View>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
      <Button
        title={busy === "approve" ? "Approving..." : "Approve"}
        disabled={busy !== undefined}
        onPress={onApprove}
      />
      <Button
        title={busy === "reject" ? "Rejecting..." : "Reject"}
        secondary
        disabled={busy !== undefined}
        onPress={onOpenReject}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  card: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 12,
  },
  itemRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  item: { fontSize: 18, fontWeight: "700", flexShrink: 1 },
  badge: {
    fontSize: 13,
    fontWeight: "700",
    borderWidth: 1,
    borderColor: "#222",
    borderRadius: 4,
    paddingHorizontal: 6,
  },
  flag: {
    fontSize: 15,
    fontWeight: "600",
    borderWidth: 1,
    borderColor: "#b00020",
    borderRadius: 6,
    padding: 8,
    color: "#b00020",
  },
  reason: { minHeight: MIN_TOUCH * 2, textAlignVertical: "top" },
  result: {
    gap: 8,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  resultText: { fontSize: 16, fontWeight: "600" },
});
