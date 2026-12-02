import { router } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, TextInput, View } from "react-native";
import { useAuthState, useDataLayer } from "../auth/provider";
import { ChangePasswordButton } from "../auth/ChangePasswordButton";
import { SignOutButton } from "../auth/SignOutButton";
import { Alert, Button, Heading, styles } from "../auth/ui";
import { BarcodeScanner } from "../components/BarcodeScanner";
import type { SellableItem } from "../db/data-layer";
import { MAX_LINE_QUANTITY, useCart } from "./cart";
import { ItemTile, isUnavailable } from "./ItemTile";
import { OpenShiftScreen } from "./OpenShiftScreen";
import { RejectedCountNotice } from "./rejected";
import { useOpenShift } from "./shift";

const FORMATS = ["ean-13", "ean-8", "upc-a", "upc-e", "code-128"] as const;

type Notice = { kind: "added" | "alert"; text: string };

const LIMIT_NOTICE: Notice = {
  kind: "alert",
  text: `Maximum ${MAX_LINE_QUANTITY} of one item`,
};

/** The frame of /pos: the gate while no shift is open, the grid while one is. */
export function PosScreen() {
  const state = useAuthState();
  const shift = useOpenShift();
  const email = state.status === "signedIn" ? state.email : "";
  const header = (
    <View style={local.header}>
      <Heading>POS home</Heading>
      <Text style={styles.sub}>{`Signed in as ${email}`}</Text>
      <ChangePasswordButton />
      <SignOutButton />
    </View>
  );
  if (shift.status === "unavailable")
    return (
      <View style={local.screen}>
        {header}
        <Alert>The till is not available. Sign out and sign in again.</Alert>
      </View>
    );
  if (shift.status === "loading")
    return (
      <View style={local.screen}>
        {header}
        <Text style={styles.sub}>Loading shift</Text>
      </View>
    );
  if (shift.status === "none") return <OpenShiftScreen header={header} />;
  return <PosGrid header={header} shiftId={shift.shift.id} />;
}

function PosGrid({ header, shiftId }: { header: ReactNode; shiftId: string }) {
  const layer = useDataLayer();
  const cart = useCart();
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<SellableItem[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!layer) return;
    try {
      return layer.sellable.watch(search, (next) => {
        if (alive.current) setRows(next);
      });
    } catch {
      // No readable local items: the grid stays on `Loading items`.
      return;
    }
  }, [layer, search]);

  if (!layer) return null;

  const add = (item: SellableItem): "added" | "limit" =>
    cart.addItem({
      id: item.id,
      name: item.name,
      unit: item.unit,
      currentPrice: item.currentPrice as number,
    });

  const onTilePress = (item: SellableItem) => {
    if (isUnavailable(item)) return;
    setNotice(add(item) === "limit" ? LIMIT_NOTICE : null);
  };

  const onScan = async ({ value }: { value: string }) => {
    setScanning(false);
    let result: Notice;
    try {
      const item = await layer.sellable.findByBarcode(value);
      if (!item) result = { kind: "alert", text: "Item not found" };
      else if (isUnavailable(item))
        result = { kind: "alert", text: "Out of stock" };
      else if (add(item) === "limit") result = LIMIT_NOTICE;
      else result = { kind: "added", text: `Added ${item.name}` };
    } catch {
      result = {
        kind: "alert",
        text: "Could not look up that barcode. Try again.",
      };
    }
    if (alive.current) setNotice(result);
  };

  if (scanning) {
    return (
      <BarcodeScanner
        formats={[...FORMATS]}
        onScan={onScan}
        onClose={() => setScanning(false)}
      />
    );
  }

  const count = cart.unitCount;
  return (
    <View style={local.screen}>
      {header}
      <View style={local.shiftBar}>
        <Text style={styles.sub}>Shift open</Text>
        <Button
          title="Close shift"
          secondary
          onPress={() => router.navigate("/pos/close-shift")}
        />
      </View>
      <RejectedCountNotice shiftId={shiftId} />
      <TextInput
        accessibilityLabel="Search items"
        placeholder="Search by name"
        value={search}
        onChangeText={(text) => {
          setNotice(null);
          setSearch(text);
        }}
        autoFocus={false}
        autoCorrect={false}
        style={styles.input}
      />
      {search !== "" ? (
        <Button
          title="Clear search"
          secondary
          onPress={() => {
            setNotice(null);
            setSearch("");
          }}
        />
      ) : null}
      <View style={local.bar}>
        <Text
          style={styles.sub}
        >{`Cart: ${count} ${count === 1 ? "item" : "items"}`}</Text>
        <Button
          title="View cart"
          secondary
          onPress={() => router.navigate("/pos/cart")}
        />
        <Button
          title="Recent sales"
          secondary
          onPress={() => router.navigate("/pos/sales")}
        />
        {rows === null ? null : (
          <Button
            title="Scan barcode"
            onPress={() => {
              setNotice(null);
              setScanning(true);
            }}
          />
        )}
      </View>
      {notice?.kind === "added" ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {notice.text}
        </Text>
      ) : notice ? (
        <Alert>{notice.text}</Alert>
      ) : null}
      {rows === null ? (
        <Text style={styles.sub}>Loading items</Text>
      ) : rows.length === 0 ? (
        <Text style={styles.sub}>no items found</Text>
      ) : (
        <FlatList
          data={rows}
          numColumns={2}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <View style={local.cell}>
              <ItemTile item={item} onPress={() => onTilePress(item)} />
            </View>
          )}
        />
      )}
    </View>
  );
}

const local = StyleSheet.create({
  screen: { flex: 1, padding: 12, gap: 8 },
  header: { gap: 4 },
  shiftBar: { gap: 8 },
  bar: { gap: 8 },
  cell: { width: "50%", padding: 4 },
});
