import { Redirect, router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { MSG } from "../auth/messages";
import { useDataLayer } from "../auth/provider";
import { Alert, Button, Heading, MIN_TOUCH, styles } from "../auth/ui";
import type { SaleDetail, SaleDetailLine } from "../db/data-layer";
import { DifferentUserError, ValidationError } from "../db/errors";
import { formatDate } from "../intake/submissions/format";
import { MAX_PESEWAS, formatGhs } from "../money/ghs";
import { NO_REFUND_TEXT, RejectionText, useSaleRejection } from "./rejected";
import { paymentLabel } from "./SalesListScreen";
import { useOpenShift } from "./shift";

type Method = "cash" | "card" | "mobile_money";

const METHODS: readonly { value: Method; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "mobile_money", label: "Mobile Money" },
];
const REASONS = [
  "Wrong item",
  "Wrong quantity",
  "Price error",
  "Damaged or faulty",
  "Customer changed mind",
  "Other",
] as const;
type Reason = (typeof REASONS)[number];
const MAX_OTHER = 200;

const NOT_AVAILABLE = "The till is not available. Sign out and sign in again.";
const OTHER_SHIFT =
  "This sale is from another shift and cannot be refunded here";
const GENERIC = "Could not request the refund. Try again.";
const LESS_LEFT = "Less is left to refund now. Check the quantity.";

interface Held {
  key: string;
  ids: string[];
}
interface Planned {
  saleLineId: string;
  quantity: number;
}

/** One sale of the open shift: its lines, and the refund and void request. */
export function SaleDetailScreen({ saleId }: { saleId: string }) {
  const layer = useDataLayer();
  const shift = useOpenShift();
  const [detail, setDetail] = useState<SaleDetail | null | undefined>(
    undefined,
  );
  const [broken, setBroken] = useState(false);
  const [lineId, setLineId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState<Reason | null>(null);
  const [other, setOther] = useState("");
  const [method, setMethod] = useState<Method | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const rejection = useSaleRejection(saleId);
  const guard = useRef(false);
  const alive = useRef(true);
  const held = useRef<Held | null>(null);
  const latest = useRef<SaleDetail | null | undefined>(undefined);
  latest.current = detail;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!layer) return;
    setDetail(undefined);
    setBroken(false);
    try {
      return layer.sales.watchDetail(
        saleId,
        (next) => {
          if (alive.current) setDetail(next);
        },
        () => {
          if (alive.current) setBroken(true);
        },
      );
    } catch {
      setBroken(true);
      return;
    }
  }, [layer, saleId]);

  if (shift.status === "unavailable" || !layer || broken)
    return (
      <View style={local.content}>
        <Alert>{NOT_AVAILABLE}</Alert>
      </View>
    );
  if (shift.status === "loading")
    return (
      <View style={local.content}>
        <Text style={styles.sub}>Loading shift</Text>
      </View>
    );
  if (shift.status === "none") return <Redirect href="/pos" />;

  const back = (
    <Button
      title="Back to sales"
      secondary
      onPress={() => router.navigate("/pos/sales")}
    />
  );
  if (detail === undefined)
    return (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={local.content}
      >
        <Heading>Sale</Heading>
        <Text style={styles.sub}>Loading sale</Text>
      </ScrollView>
    );
  if (detail === null)
    return (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={local.content}
      >
        <Heading>Sale</Heading>
        <Alert>Sale not found</Alert>
        {back}
      </ScrollView>
    );

  const sale: SaleDetail = detail;
  const sameShift = sale.shiftId === shift.shift.id;
  const noLines = sale.lines.length === 0;
  let sum = BigInt(0);
  for (const l of sale.lines)
    sum += BigInt(l.quantity) * BigInt(l.chargedUnitPrice);
  const totalText =
    sum > BigInt(MAX_PESEWAS) ? "Total unavailable" : formatGhs(Number(sum));
  const open = sale.lines.filter((l) => l.refundableQuantity > 0);
  const showForm =
    sameShift && !noLines && open.length > 0 && rejection === null;
  const selected = open.find((l) => l.id === lineId) ?? null;
  const qty = selected ? Math.min(quantity, selected.refundableQuantity) : 1;
  const voidLines = open.length;
  const voidItems = open.reduce((n, l) => n + l.refundableQuantity, 0);

  /** Any change of what is asked clears the old outcome and the held ids. */
  const touch = () => {
    held.current = null;
    setFailure(null);
    setRequested(false);
    setConfirming(false);
  };
  const reasonText = (): string | null => {
    if (reason === null) return null;
    if (reason !== "Other") return reason;
    const text = other.slice(0, MAX_OTHER).trim();
    return text === "" ? "" : `Other: ${text}`;
  };
  /** The first failing message of the reason and method checks, or null. */
  const validate = (): string | null => {
    const text = reasonText();
    if (text === null) return "Choose a reason";
    if (text === "") return "Enter the reason";
    if (method === null) return "Choose how the money was returned";
    return null;
  };

  const submit = async (kind: "one" | "void") => {
    if (guard.current) return;
    if (kind === "one" && !selected) {
      setFailure("Choose an item to refund");
      return;
    }
    const problem = validate();
    if (problem) {
      setFailure(problem);
      return;
    }
    guard.current = true;
    setBusy(true);
    setFailure(null);
    setRequested(false);
    // What the cashier saw at the tap.
    const current: SaleDetail = latest.current ?? sale;
    const chosenMethod = method as Method;
    const text = reasonText() as string;
    const plan: Planned[] =
      kind === "one"
        ? [{ saleLineId: selected!.id, quantity: qty }]
        : current.lines
            .filter((l) => l.refundableQuantity > 0)
            .map((l) => ({
              saleLineId: l.id,
              quantity: l.refundableQuantity,
            }));
    let ok = false;
    try {
      const shiftNow = await layer.shifts.current();
      if (!shiftNow) {
        setFailure("Open a shift first");
        return;
      }
      if (shiftNow.id !== current.shiftId) {
        setFailure(OTHER_SHIFT);
        return;
      }
      if (plan.length === 0) return;
      const key = JSON.stringify([kind, plan, text, chosenMethod]);
      if (held.current?.key !== key) {
        const made: string[] = [];
        for (let i = 0; i < plan.length; i++) made.push(await layer.newId());
        held.current = { key, ids: made };
      }
      const ids = held.current.ids;
      const inputs = plan.map((p, i) => ({
        id: ids[i]!,
        saleLineId: p.saleLineId,
        quantity: p.quantity,
        reason: text,
        refundMethod: chosenMethod,
      }));
      if (kind === "one") await layer.refunds.record(inputs[0]!);
      else await layer.refunds.recordMany(inputs);
      ok = true;
    } catch (e) {
      setFailure(
        e instanceof DifferentUserError
          ? MSG.differentUser
          : e instanceof ValidationError &&
              e.issues.some((i) => i.path[0] === "quantity")
            ? LESS_LEFT
            : GENERIC,
      );
    } finally {
      guard.current = false;
      if (alive.current) {
        setBusy(false);
        if (ok) {
          held.current = null;
          setLineId(null);
          setQuantity(1);
          setReason(null);
          setOther("");
          setMethod(null);
          setConfirming(false);
          setRequested(true);
        }
      }
    }
  };

  const onVoid = () => {
    if (guard.current) return;
    const problem = validate();
    if (problem) {
      setFailure(problem);
      return;
    }
    setFailure(null);
    setConfirming(true);
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Heading>Sale</Heading>
      <Text style={styles.sub}>{formatDate(sale.deviceTime)}</Text>
      <Text
        style={styles.sub}
      >{`Paid by ${paymentLabel(sale.paymentMethod)}`}</Text>
      <Text style={styles.sub}>{`Total: ${totalText}`}</Text>
      {back}
      {!sameShift ? <Alert>{OTHER_SHIFT}</Alert> : null}
      {rejection ? (
        <>
          <RejectionText rejection={rejection} />
          <Text style={styles.sub}>{NO_REFUND_TEXT}</Text>
        </>
      ) : null}
      {requested ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.notice}
        >
          Refund requested
        </Text>
      ) : null}
      {noLines ? (
        <Text style={styles.sub}>Lines are still loading</Text>
      ) : (
        sale.lines.map((line) => (
          <LineGroup
            key={line.id}
            line={line}
            canRefund={showForm}
            selected={selected?.id === line.id}
            quantity={qty}
            disabled={busy}
            onSelect={() => {
              touch();
              setLineId(line.id);
              setQuantity(1);
            }}
            onQuantity={(q) => {
              touch();
              setQuantity(q);
            }}
          />
        ))
      )}
      {sameShift && !noLines && open.length === 0 ? (
        <Text style={styles.sub}>
          Everything in this sale has been refunded
        </Text>
      ) : null}
      {showForm ? (
        <>
          <Text style={styles.label}>Reason</Text>
          <Radios
            options={REASONS.map((r) => ({ value: r, label: r }))}
            value={reason}
            disabled={busy}
            onChoose={(r) => {
              touch();
              setReason(r);
              if (r !== "Other") setOther("");
            }}
          />
          {reason ? (
            <Text style={styles.sub}>{`Reason: ${reason}`}</Text>
          ) : null}
          {reason === "Other" ? (
            <>
              <Text style={styles.label}>Describe the reason</Text>
              <TextInput
                accessibilityLabel="Refund reason"
                placeholder="What went wrong?"
                value={other}
                editable={!busy}
                maxLength={MAX_OTHER}
                onChangeText={(t) => {
                  touch();
                  setOther(t.slice(0, MAX_OTHER));
                }}
                style={styles.input}
              />
            </>
          ) : null}
          <Text style={styles.label}>Money returned by</Text>
          <Radios
            options={METHODS}
            value={method}
            disabled={busy}
            onChoose={(m) => {
              touch();
              setMethod(m);
            }}
          />
          {method ? (
            <Text style={styles.sub}>{`Returned by: ${
              METHODS.find((m) => m.value === method)!.label
            }`}</Text>
          ) : null}
          <Text style={styles.notice}>
            Refunds are sent to the Admin for review
          </Text>
          {confirming ? (
            <>
              <Text style={styles.sub}>
                {`Refund all remaining of ${voidLines} ${
                  voidLines === 1 ? "line" : "lines"
                } (${voidItems} items)?`}
              </Text>
              <Button
                title="Confirm void"
                disabled={busy}
                onPress={() => submit("void")}
              />
              <Button
                title="Cancel"
                secondary
                disabled={busy}
                onPress={() => setConfirming(false)}
              />
            </>
          ) : (
            <>
              <Button
                title="Request refund"
                disabled={busy}
                onPress={() => submit("one")}
              />
              <Button
                title="Void whole sale"
                secondary
                disabled={busy}
                onPress={onVoid}
              />
            </>
          )}
          {failure ? <Alert>{failure}</Alert> : null}
        </>
      ) : failure ? (
        <Alert>{failure}</Alert>
      ) : null}
    </ScrollView>
  );
}

function Radios<T extends string>({
  options,
  value,
  disabled,
  onChoose,
}: {
  options: readonly { value: T; label: string }[];
  value: T | null;
  disabled: boolean;
  onChoose: (value: T) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" style={local.group}>
      {options.map((o) => (
        <Pressable
          key={o.value}
          accessibilityRole="radio"
          accessibilityLabel={o.label}
          accessibilityState={{ selected: value === o.value, disabled }}
          disabled={disabled}
          onPress={() => onChoose(o.value)}
          style={[
            styles.button,
            value === o.value ? styles.buttonPrimary : styles.buttonSecondary,
            disabled && styles.buttonDisabled,
          ]}
        >
          <Text
            style={
              value === o.value ? styles.buttonText : styles.buttonTextSecondary
            }
          >
            {o.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function Step({
  title,
  label,
  disabled,
  onPress,
}: {
  title: string;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[local.step, styles.button, disabled && styles.buttonDisabled]}
    >
      <Text style={styles.buttonTextSecondary}>{title}</Text>
    </Pressable>
  );
}

function LineGroup({
  line,
  canRefund,
  selected,
  quantity,
  disabled,
  onSelect,
  onQuantity,
}: {
  line: SaleDetailLine;
  canRefund: boolean;
  selected: boolean;
  quantity: number;
  disabled: boolean;
  onSelect: () => void;
  onQuantity: (quantity: number) => void;
}) {
  const name = line.itemName ?? "Unknown item";
  const unit = line.unit ?? "";
  const each = `${formatGhs(line.chargedUnitPrice)} each`;
  const max = line.refundableQuantity;
  return (
    <View
      accessibilityLabel={`${name}, ${unit}, ${each}, sold ${line.quantity}, refunded ${line.refundedQuantity}, refundable ${max}`}
      style={local.line}
    >
      <Text numberOfLines={3} style={styles.sub}>
        {name}
      </Text>
      <Text style={styles.label}>{unit}</Text>
      <Text style={styles.label}>{each}</Text>
      <Text style={styles.sub}>{`Sold: ${line.quantity}`}</Text>
      <Text style={styles.sub}>{`Refunded: ${line.refundedQuantity}`}</Text>
      <Text style={styles.sub}>{`Refundable: ${max}`}</Text>
      {line.refunds.map((r) => (
        <Text key={r.id} style={styles.label}>
          {`Refund requested: ${r.quantity} (${r.reason})`}
        </Text>
      ))}
      {max === 0 ? <Text style={styles.sub}>Fully refunded</Text> : null}
      {canRefund && max > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Refund ${name}`}
          accessibilityState={{ selected, disabled }}
          disabled={disabled}
          onPress={onSelect}
          style={[
            styles.button,
            selected ? styles.buttonPrimary : styles.buttonSecondary,
            disabled && styles.buttonDisabled,
          ]}
        >
          <Text
            style={selected ? styles.buttonText : styles.buttonTextSecondary}
          >
            Refund
          </Text>
        </Pressable>
      ) : null}
      {selected ? (
        <>
          <Text style={styles.label}>Selected</Text>
          <View style={local.stepper}>
            <Step
              title="-"
              label={`Decrease refund quantity of ${name}`}
              disabled={disabled || quantity <= 1}
              onPress={() => onQuantity(quantity - 1)}
            />
            <Text
              accessibilityLabel={`Refund quantity ${quantity}`}
              style={styles.sub}
            >
              {String(quantity)}
            </Text>
            <Step
              title="+"
              label={`Increase refund quantity of ${name}`}
              disabled={disabled || quantity >= max}
              onPress={() => onQuantity(quantity + 1)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Refund all remaining of ${name}`}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => onQuantity(max)}
              style={[styles.button, disabled && styles.buttonDisabled]}
            >
              <Text style={styles.buttonTextSecondary}>All remaining</Text>
            </Pressable>
          </View>
          {quantity >= max ? (
            <Text style={styles.label}>{`Maximum ${max} for this line`}</Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const local = StyleSheet.create({
  content: { padding: 12, gap: 8 },
  line: {
    gap: 4,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
  },
  step: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH },
  group: { gap: 8 },
});
