import { randomUUID } from "node:crypto";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { StyleSheet, type ViewStyle } from "react-native";
import * as ItemTileModule from "./ItemTile";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Env,
} from "../auth/testing/harness";
import type { DataLayerPort } from "../auth/types";
import {
  emitScan,
  resetCameraMock,
  setPermission,
} from "../components/BarcodeScanner/testing/camera-mock";
import {
  createDataLayer,
  type DataLayer,
  type SellableItem,
} from "../db/data-layer";
import { SCHEMA_DEF } from "../db/schema-def";
import { FakeDatabase } from "../db/testing/fake-database";
import { FakeServer } from "../db/testing/fake-server";
import { FakeSession, SUPABASE_URL } from "../db/testing/harness";
import { setAuthServiceForTests } from "../runtime";

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../components/BarcodeScanner/testing/camera-mock").expoCameraMock,
);

jest.mock("./ItemTile", () => {
  const actual = jest.requireActual("./ItemTile");
  const calls: Record<string, unknown>[] = [];
  return {
    ...actual,
    __calls: calls,
    ItemTile: (props: Record<string, unknown>) => {
      calls.push(props);
      return actual.ItemTile(props);
    },
  };
});
const tileCalls = () =>
  (ItemTileModule as unknown as { __calls: Record<string, unknown>[] }).__calls;

// Test-only tap into the CartProvider the screens use: records the latest cart
// handed to any useCart() caller, so a test can seed a line through the cart API.
let mockLatestCart: import("./cart").Cart | null = null;
jest.mock("./cart", () => {
  const actual = jest.requireActual("./cart");
  return {
    ...actual,
    useCart: () => {
      const cart = actual.useCart();
      mockLatestCart = cart;
      return cart;
    },
  };
});
const NOW = "2026-11-14T10:00:00.000Z";

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date(NOW),
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
  resetCameraMock();
  setPermission("granted");
});
afterEach(() => {
  setAuthServiceForTests(null);
  jest.useRealTimers();
});

const id = (n: number) =>
  `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Seed {
  n: number;
  name: string;
  unit?: string;
  barcode?: string | null;
  active?: number;
  /** undefined: no item_price_state row */
  price?: unknown;
  stock?: string;
}
const itemRow = (s: Seed) => ({
  id: id(s.n),
  name: s.name,
  barcode: s.barcode ?? null,
  unit: s.unit ?? "each",
  active: s.active ?? 1,
});
const priceRow = (s: Seed) => ({
  id: id(s.n),
  current_price: s.price,
  stock_state: s.stock ?? "ok",
});

function seed(db: FakeDatabase, seeds: Seed[]) {
  db.applyServerRows("items", seeds.map(itemRow));
  db.applyServerRows(
    "item_price_state",
    seeds.filter((s) => "price" in s).map(priceRow),
  );
}

const MILK: Seed = {
  n: 1,
  name: "Milk tin",
  unit: "400g tin",
  barcode: "6001234567899",
  price: 1250,
};

function seedOpenShift(db: FakeDatabase) {
  db.applyServerRows("shifts", [
    {
      id: "30000000-0000-4000-8000-000000000001",
      opened_at: NOW,
      opening_float: 5000,
      closed_at: null,
      counted_cash: null,
      created_at: NOW,
    },
  ]);
}

interface Ctx {
  env: Env;
  db: FakeDatabase;
  fetchSpy: jest.Mock;
  layer: DataLayer;
  rowsSeen: SellableItem[];
}

async function mount(
  opts: {
    seeds?: Seed[];
    account?: (typeof ACCOUNTS)[keyof typeof ACCOUNTS];
    offline?: boolean;
    port?: (
      layer: DataLayer,
      ctx: { rowsSeen: SellableItem[] },
    ) => DataLayerPort;
    noLayer?: boolean;
    keepLoading?: boolean;
    /** Skip the open shift that is seeded by default. */
    noShift?: boolean;
  } = {},
): Promise<Ctx> {
  const db = new FakeDatabase();
  const server = new FakeServer();
  const fetchSpy = jest.fn(server.fetch);
  const account = opts.account ?? ACCOUNTS.cashier;
  const layer = createDataLayer({
    db,
    session: new FakeSession(account.id),
    fetch: fetchSpy,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => randomUUID(),
  });
  if (opts.seeds) seed(db, opts.seeds);
  if (!opts.noShift) seedOpenShift(db);
  if (opts.offline) db.setStatus({ connected: false, lastSyncedAt: null });
  const rowsSeen: SellableItem[] = [];
  const port = opts.port
    ? opts.port(layer, { rowsSeen })
    : ({
        ...layer,
        sellable: {
          watch: (s: string, cb: (rows: SellableItem[]) => void) =>
            layer.sellable.watch(s, (rows) => {
              rowsSeen.push(...rows);
              cb(rows);
            }),
          findByBarcode: async (b: string) => {
            const r = await layer.sellable.findByBarcode(b);
            if (r) rowsSeen.push(r);
            return r;
          },
        },
      } as unknown as DataLayerPort);
  const env = makeEnv({ dataLayer: port });
  if (opts.noLayer)
    jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
  seedStore(env.store, account);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: "/pos" });
  await screen.findByText("POS home");
  await waitFor(() => {
    expect(screen.queryByText("Loading shift")).toBeNull();
    if (!opts.keepLoading)
      expect(screen.queryByText("Loading items")).toBeNull();
  });
  return { env, db, fetchSpy, layer, rowsSeen };
}

const press = async (name: string | RegExp) =>
  fireEvent.press(screen.getByRole("button", { name }));
const tile = (label: string | RegExp) =>
  screen.getByRole("button", { name: label });
const tap = async (label: string | RegExp) => fireEvent.press(tile(label));
const type = async (value: string) =>
  fireEvent.changeText(screen.getByLabelText("Search items"), value);
const tileNames = () =>
  screen
    .getAllByRole("button")
    .map((b) => String(b.props.accessibilityLabel))
    .filter(
      (l) =>
        ![
          "Sign out",
          "Change password",
          "Scan barcode",
          "Clear search",
          "Close shift",
          "View cart",
          "Recent sales",
        ].includes(l),
    )
    .map((l) => l.split(", ")[0]!);
const isTile = (n: { props: Record<string, unknown> }) =>
  n.props.accessibilityRole === "button" &&
  ![
    "Sign out",
    "Change password",
    "Scan barcode",
    "Clear search",
    "Close shift",
    "View cart",
    "Recent sales",
  ].includes(String(n.props.accessibilityLabel));
const handledLists = () =>
  screen.root!.queryAll((n) => n.props.keyboardShouldPersistTaps === "handled");
/** Tiles per row of the grid (rows are the flex-row views that hold tiles). */
const tileRows = () =>
  screen
    .root!.queryAll(
      (n) =>
        StyleSheet.flatten(n.props.style as ViewStyle)?.flexDirection ===
          "row" && n.queryAll(isTile).length > 0,
    )
    .map((n) => n.queryAll(isTile).length);

async function scan(data: string, kind = "ean13") {
  await screen.findByTestId("camera-preview");
  await act(async () => {
    emitScan([{ type: kind, data }]);
  });
}
const openScanner = async () => {
  await press("Scan barcode");
  await screen.findByTestId("camera-preview");
};

const allText = () =>
  screen
    .queryAllByText(/./)
    .map((n) => [n.props.children].flat(5).join(""))
    .join("\n");

describe("A. data and order", () => {
  it("A1: one tile per active item, alphabetical case-insensitive, ties by id", async () => {
    await mount({
      seeds: [
        { n: 1, name: "banana", price: 100 },
        { n: 2, name: "Apple", price: 100 },
        { n: 3, name: "Cherry", price: 100 },
        { n: 5, name: "dup", price: 100 },
        { n: 4, name: "Dup", price: 100 },
      ],
    });
    await screen.findByLabelText(/^Apple/);
    expect(tileNames()).toEqual(["Apple", "banana", "Cherry", "Dup", "dup"]);
  });

  it("A2: Loading items before the first result, then no items found when empty", async () => {
    const watchers: ((rows: SellableItem[]) => void)[] = [];
    await mount({
      keepLoading: true,
      port: (layer) =>
        ({
          ...layer,
          sellable: {
            watch: (_s: string, cb: (rows: SellableItem[]) => void) => {
              watchers.push(cb);
              return () => {};
            },
            findByBarcode: layer.sellable.findByBarcode,
          },
        }) as unknown as DataLayerPort,
    });
    expect(screen.getByText("Loading items")).toBeTruthy();
    expect(screen.queryByText("no items found")).toBeNull();
    await act(async () => watchers[watchers.length - 1]?.([]));
    expect(screen.getByText("no items found")).toBeTruthy();
    expect(screen.queryByText("Loading items")).toBeNull();
  });

  it("A3: inactive items are not in the grid and their barcode is Item not found", async () => {
    await mount({
      seeds: [
        MILK,
        { n: 2, name: "Gone", barcode: "5901234123457", price: 100, active: 0 },
      ],
    });
    await screen.findByLabelText(/^Milk tin/);
    expect(tileNames()).toEqual(["Milk tin"]);
    await openScanner();
    await scan("5901234123457");
    expect(await screen.findByText("Item not found")).toBeTruthy();
  });
});

describe("B. tile content, formatting, labels", () => {
  it.each([
    ["56000", "GHS 560.00"],
    [1250, "GHS 12.50"],
    [5, "GHS 0.05"],
    [0, "GHS 0.00"],
    [100, "GHS 1.00"],
  ])("B1: price %p shows %s", async (price, text) => {
    await mount({ seeds: [{ n: 1, name: "Thing", price }] });
    await screen.findByText(text);
    expect(tile(`Thing, each, ${text}`)).toBeTruthy();
  });

  it("B2: FlatList with 2 columns and handled taps; tile layout values", async () => {
    await mount({
      seeds: [
        { n: 1, name: "A", price: 100 },
        { n: 2, name: "B", price: 100 },
        { n: 3, name: "C", price: 100 },
      ],
    });
    await screen.findByLabelText(/^A,/);
    expect(handledLists()).toHaveLength(1);
    // two columns: rows of 2 tiles and a last row of 1, as wide as the others
    expect(tileRows()).toEqual([2, 1]);
    const style = StyleSheet.flatten(tile(/^A,/).props.style);
    expect(style.minHeight).toBe(112);
    expect(style.height).toBeUndefined();
    expect(StyleSheet.flatten(screen.getByText("A").props.style)).toMatchObject(
      { fontSize: 20, fontWeight: "700" },
    );
    expect(screen.getByText("A").props.numberOfLines).toBe(3);
    expect(screen.getAllByText("each")[0]?.props.style).toMatchObject({
      fontSize: 16,
    });
    expect(screen.getAllByText("GHS 1.00")[0]?.props.style).toMatchObject({
      fontSize: 22,
      fontWeight: "700",
    });
  });

  it("B3: ok has no label; low shows Low and can be added; out shows Out, no price, disabled", async () => {
    await mount({
      seeds: [
        { n: 1, name: "Okay", price: 100 },
        { n: 2, name: "Lowly", price: 200, stock: "low" },
        { n: 3, name: "Gone", price: 300, stock: "out" },
      ],
    });
    await screen.findByLabelText(/^Okay/);
    expect(screen.getAllByText("Low")).toHaveLength(1);
    expect(screen.getAllByText("Out")).toHaveLength(1);
    expect(screen.queryByText("GHS 3.00")).toBeNull();
    const out = tile("Gone, each, out of stock");
    expect(out.props.accessibilityState).toEqual({ disabled: true });
    expect(out.props.accessible).not.toBe(false);
    await fireEvent.press(out);
    expect(screen.getByText("Cart: 0 items")).toBeTruthy();
    await tap("Lowly, each, GHS 2.00, low stock");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("B4: price 0 is a free item that can be added", async () => {
    await mount({ seeds: [{ n: 1, name: "Free", price: 0 }] });
    await tap("Free, each, GHS 0.00");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("B5: null price and a missing price row show Out and are disabled", async () => {
    await mount({
      seeds: [
        { n: 1, name: "NoPrice", price: null },
        { n: 2, name: "NoRow" },
      ],
    });
    await screen.findByLabelText(/^NoPrice/);
    for (const name of ["NoPrice", "NoRow"]) {
      const t = tile(`${name}, each, out of stock`);
      expect(t.props.accessibilityState).toEqual({ disabled: true });
      await fireEvent.press(t);
    }
    expect(screen.getAllByText("Out")).toHaveLength(2);
    expect(screen.getByText("Cart: 0 items")).toBeTruthy();
  });

  it("B6: accessibility labels and roles", async () => {
    await mount({
      seeds: [
        MILK,
        { n: 2, name: "Lowly", unit: "bag", price: 200, stock: "low" },
        { n: 3, name: "Gone", unit: "box", price: 300, stock: "out" },
      ],
    });
    await screen.findByLabelText("Milk tin, 400g tin, GHS 12.50");
    expect(tile("Lowly, bag, GHS 2.00, low stock")).toBeTruthy();
    expect(tile("Gone, box, out of stock")).toBeTruthy();
    expect(screen.getByLabelText("Search items")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scan barcode" })).toBeTruthy();
  });

  it("B7: a tile's touch target is at least 48 dp", async () => {
    await mount({ seeds: [MILK] });
    const style = StyleSheet.flatten(
      (await screen.findByLabelText(/^Milk/)).props.style,
    );
    expect(style.minHeight).toBeGreaterThanOrEqual(48);
    expect(style.minWidth).toBeGreaterThanOrEqual(48);
  });
});

describe("C. search", () => {
  const seeds: Seed[] = [
    MILK,
    { n: 2, name: "Rice", price: 100 },
    { n: 3, name: "50% oil", price: 100 },
  ];

  it("C1: field label, placeholder, not auto-focused; filters while typing", async () => {
    await mount({ seeds });
    const input = screen.getByLabelText("Search items");
    expect(input.props.placeholder).toBe("Search by name");
    expect(input.props.autoFocus).toBeFalsy();
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await screen.findByLabelText(/^Rice/);
    await type("mil");
    await waitForNames(["Milk tin"]);
    await type("  MILK ");
    await waitForNames(["Milk tin"]);
  });

  it("C2: % matches only a name containing %; a barcode finds nothing", async () => {
    await mount({ seeds });
    await screen.findByLabelText(/^Rice/);
    await type("%");
    await waitForNames(["50% oil"]);
    await type("6001234567899");
    expect(await screen.findByText("no items found")).toBeTruthy();
    expect(tileNames()).toEqual([]);
  });

  it("C3: no match shows no items found; whitespace shows all", async () => {
    await mount({ seeds });
    await screen.findByLabelText(/^Rice/);
    await type("zzz");
    expect(await screen.findByText("no items found")).toBeTruthy();
    await type("   ");
    await waitForNames(["50% oil", "Milk tin", "Rice"]);
  });

  it("C4: Clear search appears only with text and restores the grid", async () => {
    await mount({ seeds });
    await screen.findByLabelText(/^Rice/);
    await type("rice");
    await waitForNames(["Rice"]);
    const clear = screen.getByRole("button", { name: "Clear search" });
    expect(
      StyleSheet.flatten(clear.props.style).minHeight,
    ).toBeGreaterThanOrEqual(48);
    await fireEvent.press(clear);
    await waitForNames(["50% oil", "Milk tin", "Rice"]);
    expect(screen.getByLabelText("Search items").props.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("C5: the search text is kept while the scanner is open and after it closes", async () => {
    await mount({ seeds });
    await screen.findByLabelText(/^Rice/);
    await type("ri");
    await waitForNames(["Rice"]);
    await openScanner();
    await press("Close scanner");
    expect(screen.getByLabelText("Search items").props.value).toBe("ri");
    await waitForNames(["Rice"]);
  });
});

async function waitForNames(names: string[]) {
  await waitFor(() => expect(tileNames()).toEqual(names));
  if (names.length === 0)
    expect(screen.getByText("no items found")).toBeTruthy();
}

describe("D. cart", () => {
  it("D1: tap adds one unit, again adds another; indicator counts units", async () => {
    await mount({
      seeds: [MILK, { n: 2, name: "Rice", price: 56000 }],
    });
    expect(await screen.findByText("Cart: 0 items")).toBeTruthy();
    await tap("Milk tin, 400g tin, GHS 12.50");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
    await tap("Milk tin, 400g tin, GHS 12.50");
    await tap("Rice, each, GHS 560.00");
    expect(screen.getByText("Cart: 3 items")).toBeTruthy();
    expect(screen.getByText("Cart: 3 items").props.accessibilityRole).not.toBe(
      "button",
    );
  });

  it("D2: at 999 a tap adds nothing and shows Maximum 999 of one item", async () => {
    await mount({ seeds: [MILK] });
    const label = "Milk tin, 400g tin, GHS 12.50";
    await screen.findByLabelText(label);
    // Quantity 998 through the cart API (1 to 998 is the cart's own logic, see
    // cart.test.tsx), then one real tap reaches 999.
    await act(async () => {
      mockLatestCart!.addItem({
        id: id(MILK.n),
        name: "Milk tin",
        unit: "400g tin",
        currentPrice: 1250,
      });
      mockLatestCart!.setQuantity(id(MILK.n), 998);
    });
    await tap(label);
    expect(screen.getByText("Cart: 999 items")).toBeTruthy();
    expect(screen.queryByText("Maximum 999 of one item")).toBeNull();
    await tap(label);
    expect(screen.getByText("Cart: 999 items")).toBeTruthy();
    const notice = screen.getByText("Maximum 999 of one item");
    expect(notice.props.accessibilityRole).toBe("alert");
  });

  it("D3: with no open shift the gate shows and no tile exists", async () => {
    const { db } = await mount({ seeds: [MILK], noShift: true });
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(screen.queryByLabelText("Milk tin, 400g tin, GHS 12.50")).toBeNull();
    expect(screen.queryByLabelText("Search items")).toBeNull();
    expect(screen.queryByText(/^Cart:/)).toBeNull();
    expect(db.rows("shifts")).toEqual([]);
  });

  it("D4: the cart survives the scanner and navigating to /pos again", async () => {
    await mount({ seeds: [MILK] });
    await tap("Milk tin, 400g tin, GHS 12.50");
    await openScanner();
    await press("Close scanner");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
    await act(async () => router.navigate("/pos"));
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("D5: signing out and signing in as cashier2 shows Cart: 0 items", async () => {
    const { db } = await mount({ seeds: [MILK] });
    await tap("Milk tin, 400g tin, GHS 12.50");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
    // An open shift blocks sign-out (#34): it is closed (as if on the server) first.
    await act(async () =>
      db.applyServerRows("shifts", [
        { ...db.rows("shifts")[0]!, closed_at: NOW, counted_cash: 5000 },
      ]),
    );
    await press("Sign out");
    await screen.findByLabelText("Email");
    // The next cashier has an open shift of their own.
    seedOpenShift(db);
    await fireEvent.changeText(
      screen.getByLabelText("Email"),
      ACCOUNTS.cashier2.email,
    );
    await fireEvent.changeText(
      screen.getByLabelText("Password"),
      ACCOUNTS.cashier2.password,
    );
    await press("Sign in");
    await screen.findByText("POS home");
    expect(await screen.findByText("Cart: 0 items")).toBeTruthy();
  });
});

describe("E. scan flow", () => {
  it("E1: Scan barcode opens the scanner with the five formats", async () => {
    await mount({ seeds: [MILK] });
    await openScanner();
    expect(screen.queryByLabelText(/^Milk tin/)).toBeNull();
    const { cameraProps } = jest.requireActual(
      "../components/BarcodeScanner/testing/camera-mock",
    ) as typeof import("../components/BarcodeScanner/testing/camera-mock");
    expect(cameraProps()?.barcodeScannerSettings?.barcodeTypes.sort()).toEqual(
      ["code128", "ean13", "ean8", "upc_a", "upc_e"].sort(),
    );
    await press("Close scanner");
    const button = StyleSheet.flatten(
      screen.getByRole("button", { name: "Scan barcode" }).props.style,
    );
    expect(button.minHeight).toBeGreaterThanOrEqual(48);
  });

  it("E2: Close returns to the grid with no message and the cart unchanged", async () => {
    await mount({ seeds: [MILK] });
    await tap("Milk tin, 400g tin, GHS 12.50");
    await openScanner();
    await press("Close scanner");
    expect(await screen.findByLabelText(/^Milk tin/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("E3: a known barcode adds one unit, shows Added <name>, and a second scan adds another", async () => {
    await mount({ seeds: [MILK] });
    await openScanner();
    await scan(MILK.barcode!);
    const notice = await screen.findByText("Added Milk tin");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
    await openScanner();
    await scan(MILK.barcode!);
    await screen.findByText("Added Milk tin");
    expect(screen.getByText("Cart: 2 items")).toBeTruthy();
  });

  it("E4: out stock and a null price give Out of stock and add nothing", async () => {
    await mount({
      seeds: [
        {
          n: 1,
          name: "Gone",
          barcode: "6001234567899",
          price: 100,
          stock: "out",
        },
        { n: 2, name: "NoPrice", barcode: "5901234123457", price: null },
      ],
    });
    await openScanner();
    await scan("6001234567899");
    const notice = await screen.findByText("Out of stock");
    expect(notice.props.accessibilityRole).toBe("alert");
    await openScanner();
    await scan("5901234123457");
    await screen.findByText("Out of stock");
    expect(screen.getByText("Cart: 0 items")).toBeTruthy();
  });

  it("E5: an unknown barcode gives Item not found", async () => {
    await mount({ seeds: [MILK] });
    await openScanner();
    await scan("5901234123457");
    expect(await screen.findByText("Item not found")).toBeTruthy();
    expect(screen.getByText("Cart: 0 items")).toBeTruthy();
  });

  it("E6: a rejecting lookup gives the could-not-look-up notice and adds nothing", async () => {
    await mount({
      port: (layer) =>
        ({
          ...layer,
          sellable: {
            watch: layer.sellable.watch,
            findByBarcode: async () => {
              throw new Error("boom");
            },
          },
        }) as unknown as DataLayerPort,
      seeds: [MILK],
    });
    await openScanner();
    await scan(MILK.barcode!);
    expect(
      await screen.findByText("Could not look up that barcode. Try again."),
    ).toBeTruthy();
    expect(screen.getByText("Cart: 0 items")).toBeTruthy();
  });

  it("E7: the notice is cleared by a tile tap, a search edit or opening the scanner; at most one shows", async () => {
    await mount({ seeds: [MILK] });
    await openScanner();
    await scan("5901234123457");
    await screen.findByText("Item not found");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await tap("Milk tin, 400g tin, GHS 12.50");
    expect(screen.queryByText("Item not found")).toBeNull();

    await openScanner();
    await scan(MILK.barcode!);
    await screen.findByText("Added Milk tin");
    expect(screen.queryByText("Item not found")).toBeNull();
    await type("m");
    expect(screen.queryByText("Added Milk tin")).toBeNull();

    await openScanner();
    await scan("5901234123457");
    await screen.findByText("Item not found");
    await openScanner();
    expect(screen.queryByText("Item not found")).toBeNull();
    await press("Close scanner");
    expect(screen.queryByText("Item not found")).toBeNull();
  });

  it("E8: UPC-A and EAN-13 are different strings (known gap, #135)", async () => {
    // The scanner reports an EAN-13 that starts with 0 as UPC-A without the 0, so the stored
    // 13-digit string is not found by that scan.
    const { layer } = await mount({
      seeds: [{ n: 1, name: "Cola", barcode: "0036000291452", price: 100 }],
    });
    await openScanner();
    await scan("0036000291452");
    expect(await screen.findByText("Item not found")).toBeTruthy();
    expect(await layer.sellable.findByBarcode("036000291452")).toBeNull();
    expect(await layer.sellable.findByBarcode("0036000291452")).not.toBeNull();
  });

  it("E9: the reverse gap: stored UPC-A is not found by the EAN-13 string", async () => {
    const { layer } = await mount({
      seeds: [{ n: 1, name: "Cola", barcode: "036000291452", price: 100 }],
    });
    expect(await layer.sellable.findByBarcode("0036000291452")).toBeNull();
    expect(await layer.sellable.findByBarcode("036000291452")).not.toBeNull();
  });
});

describe("F. live data and offline", () => {
  it("F1: a changed price shows at once and the next tap adds the new price", async () => {
    const { db } = await mount({ seeds: [MILK] });
    await screen.findByText("GHS 12.50");
    await act(async () =>
      db.applyServerRows("item_price_state", [
        { id: id(1), current_price: "9900", stock_state: "ok" },
      ]),
    );
    expect(await screen.findByText("GHS 99.00")).toBeTruthy();
    expect(screen.queryByText("GHS 12.50")).toBeNull();
    await tap("Milk tin, 400g tin, GHS 99.00");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("F2: stock changes show at once: ok to low, to out, and out back to tappable", async () => {
    const { db } = await mount({ seeds: [MILK] });
    await screen.findByText("GHS 12.50");
    const set = (stock_state: string) =>
      act(async () =>
        db.applyServerRows("item_price_state", [
          { id: id(1), current_price: 1250, stock_state },
        ]),
      );
    await set("low");
    expect(await screen.findByText("Low")).toBeTruthy();
    await set("out");
    expect(await screen.findByText("Out")).toBeTruthy();
    expect(screen.queryByText("GHS 12.50")).toBeNull();
    expect(tile(/out of stock/).props.accessibilityState.disabled).toBe(true);
    await set("ok");
    expect(await screen.findByText("GHS 12.50")).toBeTruthy();
    await tap("Milk tin, 400g tin, GHS 12.50");
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("F3: a deactivated item's tile disappears", async () => {
    const { db } = await mount({
      seeds: [MILK, { n: 2, name: "Rice", price: 100 }],
    });
    await screen.findByLabelText(/^Rice/);
    await act(async () =>
      db.applyServerRows("items", [itemRow({ ...MILK, active: 0 })]),
    );
    await waitForNames(["Rice"]);
  });

  it("F4: an item in the cart keeps its price when the price later changes", async () => {
    const { db } = await mount({ seeds: [MILK] });
    await tap("Milk tin, 400g tin, GHS 12.50");
    await act(async () =>
      db.applyServerRows("item_price_state", [
        { id: id(1), current_price: 9900, stock_state: "out" },
      ]),
    );
    await screen.findByText("Out");
    // The cart is the seam #32 reads: the line is a snapshot, so the count stays.
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
  });

  it("F5: offline, the grid, search, tap and scan work and the fetch spy is never called", async () => {
    const { db, fetchSpy } = await mount({
      seeds: [MILK, { n: 2, name: "Rice", price: 100 }],
      offline: true,
    });
    expect(db.status().connected).toBe(false);
    await screen.findByLabelText(/^Rice/);
    await type("rice");
    await waitForNames(["Rice"]);
    await tap("Rice, each, GHS 1.00");
    await openScanner();
    await scan(MILK.barcode!);
    await screen.findByText("Added Milk tin");
    expect(screen.getByText("Cart: 2 items")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("G. privacy", () => {
  const states: Seed[] = [
    {
      n: 1,
      name: "Okay 5kg",
      unit: "5kg bag",
      barcode: "6001234567899",
      price: 1250,
    },
    { n: 2, name: "Lowly", unit: "12 pack", price: 200, stock: "low" },
    { n: 3, name: "Gone", unit: "20L", price: 300, stock: "out" },
    { n: 4, name: "NoPrice", unit: "1", price: null },
    { n: 5, name: "NoRow", unit: "box" },
  ];

  it("G1: every row from layer.sellable has exactly the six keys", async () => {
    const { rowsSeen } = await mount({ seeds: states });
    await screen.findByLabelText(/^Okay/);
    expect(rowsSeen.length).toBeGreaterThan(0);
    for (const row of rowsSeen)
      expect(Object.keys(row).sort()).toEqual([
        "barcode",
        "currentPrice",
        "id",
        "name",
        "stockState",
        "unit",
      ]);
  });

  it("G2: ItemTile props are exactly item and onPress", async () => {
    await mount({ seeds: states });
    await screen.findByLabelText(/^Okay/);
    const calls = tileCalls().slice(-5);
    expect(
      new Set(tileCalls().map((c) => (c.item as SellableItem).id)).size,
    ).toBe(5);
    for (const props of calls) {
      expect(Object.keys(props).sort()).toEqual(["item", "onPress"]);
      expect(Object.keys(props.item as object).sort()).toEqual([
        "barcode",
        "currentPrice",
        "id",
        "name",
        "stockState",
        "unit",
      ]);
    }
  });

  it("G3: the local columns read are exactly the listed ones and none is sensitive", () => {
    const items = Object.keys(SCHEMA_DEF.items.columns).sort();
    const prices = Object.keys(SCHEMA_DEF.item_price_state.columns).sort();
    expect(items).toEqual(["active", "barcode", "name", "unit"]);
    expect(prices).toEqual(["current_price", "stock_state"]);
    for (const c of [...items, ...prices])
      expect(c).not.toMatch(
        /cost|quantity|stock$|batch|threshold|target|margin|profit/,
      );
  });

  it("G4: the rendered text has no sensitive words and no digits besides prices, the count, names and units", async () => {
    await mount({ seeds: states });
    await screen.findByLabelText(/^Okay/);
    await tap(/^Okay/);
    let text = allText();
    for (const s of states) {
      text = text.replaceAll(s.name, "").replaceAll(s.unit ?? "each", "");
    }
    text = text.replace(/GHS \d+\.\d\d/g, "").replace(/Cart: \d+ items?/g, "");
    expect(text).not.toMatch(/\d/);
    expect(allText().toLowerCase()).not.toMatch(
      /cost|margin|profit|quantity|stock level|batch|threshold/,
    );
  });

  it("G5: the only stock words are Low, Out, Out of stock and the accessibility texts", async () => {
    await mount({ seeds: states });
    await screen.findByLabelText(/^Okay/);
    expect(allText().replaceAll("fifostockpos", "")).not.toMatch(/stock/i);
    expect(screen.getAllByText("Low")).toHaveLength(1);
    expect(screen.getAllByText("Out")).toHaveLength(3);
  });
});

describe("H. frame", () => {
  it("H1: keeps the heading, signed-in line and Sign out", async () => {
    await mount({ seeds: [MILK] });
    expect(screen.getByText("POS home").props.accessibilityRole).toBe("header");
    expect(
      screen.getByText(`Signed in as ${ACCOUNTS.cashier.email}`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("H2: with no data layer it shows the alert and Sign out, and no grid", async () => {
    await mount({ noLayer: true });
    const alert = screen.getByText(
      "The till is not available. Sign out and sign in again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByLabelText("Search items")).toBeNull();
    expect(screen.queryByRole("button", { name: "Scan barcode" })).toBeNull();
    expect(handledLists()).toHaveLength(0);
  });
});
