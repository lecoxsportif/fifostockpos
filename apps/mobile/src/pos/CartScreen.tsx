import { Redirect, router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { MSG } from "../auth/messages";
import { useDataLayer } from "../auth/provider";
import { Alert, Button, Heading, MIN_TOUCH, styles } from "../auth/ui";
import { DifferentUserError } from "../db/errors";
import { formatGhs } from "../money/ghs";
import {
  MAX_LINE_QUANTITY,
  cartTotal,
  lineTotal,
  useCart,
  type CartLine,
  type SaleAttempt,
} from "./cart";
import { CLOCK_BEHIND_TEXT } from "./rejected";
import { RECEIPT_SHOP_NAME, buildReceipt, type ReceiptLine } from "./receipt";
import { useOpenShift } from "./shift";

type Method = "cash" | "card" | "mobile_money";

const METHODS: readonly { value: Method; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "mobile_money", label: "Mobile Money" },
];
const labelOf = (m: Method) => METHODS.find((x) => x.value === m)!.label;
const PLACEHOLDER: Record<Method, string> = {
  cash: "",
  card: "Card approval number",
  mobile_money: "Mobile Money transaction ID",
};
const MAX_REFERENCE = 64;
const TOO_LARGE = "The total is too large. Remove or reduce items.";

interface Done {
  totalPesewas: number;
  method: Method;
  /** Built when the sale completes; the cart is cleared by then. */
  receipt: string;
}

/** Cart review, payment method and Complete Sale; then the confirmation. */
export function CartScreen() {
  const layer = useDataLayer();
  const shift = useOpenShift();
  const cart = useCart();
  const [method, setMethod] = useState<Method | null>(null);
  const [reference, setReference] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const guard = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (done) return <Confirmation done={done} />;

  if (shift.status === "unavailable" || !layer)
    return (
      <View style={local.content}>
        <Alert>The till is not available. Sign out and sign in again.</Alert>
      </View>
    );
  if (shift.status === "loading")
    return (
      <View style={local.content}>
        <Text style={styles.sub}>Loading shift</Text>
      </View>
    );
  if (shift.status === "none") return <Redirect href="/pos" />;

  const lines = cart.lines;
  const total = cartTotal(lines);
  const canComplete = lines.length > 0 && total.ok && !busy;

  const choose = (next: Method) => {
    if (busy) return;
    setFailure(null);
    setMethod(next);
    if (next === "cash") setReference("");
  };

  const complete = async () => {
    if (guard.current || lines.length === 0 || !total.ok) return;
    if (method === null) {
      setFailure("Choose a payment method");
      return;
    }
    guard.current = true;
    setBusy(true);
    setFailure(null);
    // The sale holds exactly what the cashier saw at the tap.
    const snapshot: readonly CartLine[] = lines;
    const chosen = method;
    const trimmed =
      chosen === "cash" ? "" : reference.slice(0, MAX_REFERENCE).trim();
    const paymentReference = trimmed === "" ? null : trimmed;
    const snapshotTotal = total.pesewas;
    let completed: Done | null = null;
    try {
      const current = await layer.shifts.current();
      if (!current) {
        setFailure("Open a shift first");
        return;
      }
      // The server rejects a sale stamped before the shift opened (#107); equal is allowed.
      const clock = Date.parse(layer.now?.() ?? new Date().toISOString());
      if (clock < Date.parse(current.openedAt)) {
        setFailure(CLOCK_BEHIND_TEXT);
        return;
      }
      const held = cart.saleAttempt;
      const lineIds: Record<string, string> = { ...held?.lineIds };
      for (const line of snapshot) lineIds[line.itemId] ??= await layer.newId();
      const attempt: SaleAttempt = {
        saleId: held?.saleId ?? (await layer.newId()),
        lineIds,
      };
      cart.setSaleAttempt(attempt);
      const saleId = await layer.sales.record({
        id: attempt.saleId,
        shiftId: current.id,
        paymentMethod: chosen,
        paymentReference,
        lines: snapshot.map((line) => ({
          id: lineIds[line.itemId]!,
          itemId: line.itemId,
          quantity: line.quantity,
          chargedUnitPrice: line.unitPrice,
        })),
      });
      let recorded = snapshotTotal;
      let receiptTime = new Date().toISOString();
      let receiptLines: ReceiptLine[] = snapshot.map((l) => ({
        name: l.name,
        unit: l.unit,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
      }));
      try {
        const stored = await layer.sales.get(saleId);
        if (stored) {
          let sum = BigInt(0);
          for (const l of stored.lines)
            sum += BigInt(l.quantity) * BigInt(l.chargedUnitPrice);
          recorded = Number(sum);
          receiptTime = stored.deviceTime;
          receiptLines = stored.lines.map((l) => {
            const cartLine = snapshot.find((c) => c.itemId === l.itemId);
            return {
              name: cartLine?.name ?? l.item?.name,
              unit: cartLine?.unit ?? l.item?.unit,
              quantity: l.quantity,
              unitPrice: l.chargedUnitPrice,
            };
          });
        }
      } catch {
        // The sale is stored; the total of the snapshot is the same number.
      }
      cart.clear();
      completed = {
        totalPesewas: recorded,
        method: chosen,
        receipt: buildReceipt({
          shopName: RECEIPT_SHOP_NAME,
          deviceTime: receiptTime,
          method: chosen,
          lines: receiptLines,
        }),
      };
    } catch (e) {
      setFailure(
        e instanceof DifferentUserError
          ? MSG.differentUser
          : "Could not complete the sale. Try again.",
      );
    } finally {
      guard.current = false;
      if (alive.current) {
        setBusy(false);
        if (completed) setDone(completed);
      }
    }
  };

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.content}
    >
      <Heading>Cart</Heading>
      <Button
        title="Back to items"
        secondary
        onPress={() => router.navigate("/pos")}
      />
      {lines.length === 0 ? (
        <Text style={styles.sub}>Your cart is empty</Text>
      ) : (
        <>
          {lines.map((line) => (
            <LineRow
              key={line.itemId}
              line={line}
              disabled={busy}
              onQuantity={(q) => cart.setQuantity(line.itemId, q)}
              onRemove={() => cart.removeLine(line.itemId)}
            />
          ))}
          {total.ok ? (
            <Text
              style={styles.sub}
            >{`Total: ${formatGhs(total.pesewas)}`}</Text>
          ) : (
            <Alert>{TOO_LARGE}</Alert>
          )}
          <Text style={styles.label}>Payment method</Text>
          <View accessibilityRole="radiogroup" style={local.methods}>
            {METHODS.map((m) => (
              <Pressable
                key={m.value}
                accessibilityRole="radio"
                accessibilityLabel={m.label}
                accessibilityState={{
                  selected: method === m.value,
                  disabled: busy,
                }}
                disabled={busy}
                onPress={() => choose(m.value)}
                style={[
                  styles.button,
                  method === m.value
                    ? styles.buttonPrimary
                    : styles.buttonSecondary,
                  busy && styles.buttonDisabled,
                ]}
              >
                <Text
                  style={
                    method === m.value
                      ? styles.buttonText
                      : styles.buttonTextSecondary
                  }
                >
                  {m.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {method ? (
            <Text style={styles.sub}>{`Paying by: ${labelOf(method)}`}</Text>
          ) : null}
          {method === "card" || method === "mobile_money" ? (
            <>
              <Text style={styles.label}>Reference (optional)</Text>
              <TextInput
                accessibilityLabel="Payment reference (optional)"
                placeholder={PLACEHOLDER[method]}
                value={reference}
                editable={!busy}
                maxLength={MAX_REFERENCE}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(text) => {
                  setFailure(null);
                  setReference(text.slice(0, MAX_REFERENCE));
                }}
                style={styles.input}
              />
            </>
          ) : null}
        </>
      )}
      {failure ? <Alert>{failure}</Alert> : null}
      <Button
        title="Complete Sale"
        disabled={!canComplete}
        onPress={complete}
      />
    </ScrollView>
  );
}

function Confirmation({ done }: { done: Done }) {
  const [sharing, setSharing] = useState(false);
  const [shareFailed, setShareFailed] = useState(false);
  // A ref, not state: two presses in the same frame share once.
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const share = async () => {
    if (busy.current) return;
    busy.current = true;
    setSharing(true);
    setShareFailed(false);
    try {
      await Share.share({ message: done.receipt });
    } catch {
      if (alive.current) setShareFailed(true);
    } finally {
      busy.current = false;
      if (alive.current) setSharing(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={local.content}>
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={styles.heading}
      >
        Sale completed
      </Text>
      <Text style={styles.sub}>{`Total: ${formatGhs(done.totalPesewas)}`}</Text>
      <Text style={styles.sub}>{`Paid by ${labelOf(done.method)}`}</Text>
      <Button
        title="Share receipt"
        disabled={sharing}
        onPress={() => void share()}
      />
      {shareFailed ? (
        <Alert>Could not share the receipt. Try again.</Alert>
      ) : null}
      <Button title="New sale" onPress={() => router.navigate("/pos")} />
    </ScrollView>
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

function LineRow({
  line,
  disabled,
  onQuantity,
  onRemove,
}: {
  line: CartLine;
  disabled: boolean;
  onQuantity: (quantity: number) => void;
  onRemove: () => void;
}) {
  const each = `${formatGhs(line.unitPrice)} each`;
  const lt = lineTotal(line);
  const totalText = lt.ok ? formatGhs(lt.pesewas) : "Too large";
  return (
    <View
      accessibilityLabel={`${line.name}, ${line.unit}, ${each}, quantity ${line.quantity}, line total ${totalText}`}
      style={local.line}
    >
      <Text numberOfLines={3} style={styles.sub}>
        {line.name}
      </Text>
      <Text style={styles.label}>{line.unit}</Text>
      <Text style={styles.label}>{each}</Text>
      <View style={local.stepper}>
        <Step
          title="-"
          label={`Decrease quantity of ${line.name}`}
          disabled={disabled || line.quantity <= 1}
          onPress={() => onQuantity(line.quantity - 1)}
        />
        <Text
          accessibilityLabel={`Quantity ${line.quantity}`}
          style={styles.sub}
        >
          {String(line.quantity)}
        </Text>
        <Step
          title="+"
          label={`Increase quantity of ${line.name}`}
          disabled={disabled || line.quantity >= MAX_LINE_QUANTITY}
          onPress={() => onQuantity(line.quantity + 1)}
        />
      </View>
      {line.quantity >= MAX_LINE_QUANTITY ? (
        <Text
          style={styles.label}
        >{`Maximum ${MAX_LINE_QUANTITY} of one item`}</Text>
      ) : null}
      <Text style={styles.sub}>{totalText}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${line.name}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onRemove}
        style={[local.remove, styles.button, disabled && styles.buttonDisabled]}
      >
        <Text style={styles.buttonTextSecondary}>Remove</Text>
      </Pressable>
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
  stepper: { flexDirection: "row", alignItems: "center", gap: 12 },
  step: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH },
  remove: { minWidth: MIN_TOUCH },
  methods: { gap: 8 },
});
