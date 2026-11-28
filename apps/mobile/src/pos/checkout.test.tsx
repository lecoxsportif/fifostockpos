import fs from "node:fs";
import path from "node:path";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { Share } from "react-native";
import { ACCOUNTS, makeEnv, seedStore } from "../auth/testing/harness";
import { MSG } from "../auth/messages";
import type { DataLayerPort } from "../auth/types";
import { createDataLayer, type DataLayer } from "../db/data-layer";
import { DifferentUserError, ValidationError } from "../db/errors";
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
const MAX = 9007199254740991;
const iid = (n: number) =>
  `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SHIFT_ID = "30000000-0000-4000-8000-000000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type SaleInput = Parameters<DataLayer["sales"]["record"]>[0];

afterEach(() => {
  setAuthServiceForTests(null);
  jest.restoreAllMocks();
});

const SEEDS = [
  { n: 1, name: "Milk tin", unit: "400g tin", price: 1250 },
  { n: 2, name: "Pepper", unit: "sachet", price: 5 },
  { n: 3, name: "Free gift", unit: "each", price: 0 },
  { n: 4, name: "Rice", unit: "1kg bag", price: 56000 },
  { n: 5, name: "Huge", unit: "each", price: MAX },
  { n: 6, name: "Huge two", unit: "each", price: MAX },
];

function seedOpenShift(db: FakeDatabase) {
  db.applyServerRows("shifts", [
    {
      id: SHIFT_ID,
      opened_at: NOW,
      opening_float: 5000,
      closed_at: null,
      counted_cash: null,
      created_at: NOW,
    },
  ]);
}

async function mount(
  opts: { offline?: boolean; url?: string; noShift?: boolean } = {},
) {
  const db = new FakeDatabase();
  const server = new FakeServer();
  const fetchSpy = jest.fn(server.fetch);
  let n = 1000;
  const layer = createDataLayer({
    db,
    session: new FakeSession(ACCOUNTS.cashier.id),
    fetch: fetchSpy,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => `40000000-0000-4000-8000-${String(n++).padStart(12, "0")}`,
    now: () => NOW,
  });
  db.applyServerRows(
    "items",
    SEEDS.map((s) => ({
      id: iid(s.n),
      name: s.name,
      barcode: null,
      unit: s.unit,
      active: 1,
    })),
  );
  db.applyServerRows(
    "item_price_state",
    SEEDS.map((s) => ({
      id: iid(s.n),
      current_price: s.price,
      stock_state: "ok",
    })),
  );
  if (!opts.noShift) seedOpenShift(db);
  db.setStatus({ connected: !opts.offline, lastSyncedAt: null });
  const record = jest.fn((input: SaleInput) => layer.sales.record(input));
  const get = jest.fn((id: string) => layer.sales.get(id));
  const current = jest.fn(() => layer.shifts.current());
  const newId = jest.fn(() => layer.newId());
  // The screens see only this: sales has record, get and the two watches.
  const port = {
    ...layer,
    newId,
    shifts: { ...layer.shifts, current },
    sales: {
      record,
      get,
      watchForShift: layer.sales.watchForShift,
      watchDetail: layer.sales.watchDetail,
    },
  } as unknown as DataLayerPort;
  const env = makeEnv({ dataLayer: port });
  seedStore(env.store, ACCOUNTS.cashier);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: opts.url ?? "/pos" });
  await screen.findByText("POS home");
  await waitFor(() => {
    expect(screen.queryByText("Loading shift")).toBeNull();
  });
  return { db, layer, fetchSpy, record, get, current, newId, port };
}

type Ctx = Awaited<ReturnType<typeof mount>>;

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.press(btn(name));
const radio = (name: string) => screen.getByRole("radio", { name });
const field = () => screen.getByLabelText("Payment reference (optional)");
const tileFor = (name: string) =>
  screen.getByLabelText(new RegExp(`^${name},`));

/** Adds items on the grid (waits for the tiles), then opens the cart screen. */
async function addAll(items: [name: string, times?: number][]) {
  for (const [name, times = 1] of items) {
    await screen.findByLabelText(new RegExp(`^${name},`));
    for (let i = 0; i < times; i++) await fireEvent.press(tileFor(name));
  }
}
async function openCart() {
  await press("View cart");
  await waitFor(() => expect(screen).toHavePathname("/pos/cart"));
}
async function cartWith(
  ctx: Ctx | null,
  items: [name: string, times?: number][],
) {
  const c = ctx ?? (await mount());
  await addAll(items);
  await openCart();
  return c;
}

const allText = () =>
  screen
    .queryAllByText(/./)
    .map((n) => [n.props.children].flat(5).join(""))
    .join("\n");
const crud = (db: FakeDatabase) =>
  db.rows("ps_crud").map((r) => ({
    op: String(r.op),
    tbl: String(r.tbl),
    data: r.data ? (JSON.parse(String(r.data)) as Record<string, unknown>) : {},
  }));
/** One press that does not wait for the handler's promise (the write may be held). */
const pressOnce = (button: ReturnType<typeof screen.getByRole>) =>
  act(async () => {
    const click = button.props.onClick as (e: object) => void;
    click({ stopPropagation: () => {}, nativeEvent: {} });
  });
const pressTwice = (button: ReturnType<typeof screen.getByRole>) =>
  act(async () => {
    const click = button.props.onClick as (e: object) => void;
    const event = { stopPropagation: () => {}, nativeEvent: {} };
    click(event);
    click(event);
  });

describe("A. entry, routing and gate", () => {
  it("A1: View cart sits next to the unchanged Cart text and the cart survives the trip", async () => {
    await mount();
    await addAll([["Milk tin", 2], ["Rice"]]);
    expect(screen.getByText("Cart: 3 items").props.accessibilityRole).not.toBe(
      "button",
    );
    expect(btn("View cart")).toBeTruthy();
    await openCart();
    expect(screen.getByText("Cart")).toBeTruthy();
    await press("Back to items");
    await screen.findByText("Cart: 3 items");
    expect(screen).toHavePathname("/pos");
    await press("View cart");
    expect(screen.getByLabelText(/^Milk tin, .*quantity 2/)).toBeTruthy();
    expect(screen.getByLabelText(/^Rice, .*quantity 1/)).toBeTruthy();
  });

  it("A2: /pos/cart with no open shift redirects to the gate", async () => {
    await mount({ noShift: true, url: "/pos/cart" });
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("A3: no data layer shows the alert", async () => {
    const env = makeEnv({ dataLayer: null as unknown as DataLayerPort });
    jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
    seedStore(env.store, ACCOUNTS.cashier);
    setAuthServiceForTests(env.service);
    await renderRouter("./app", { initialUrl: "/pos/cart" });
    const alert = await screen.findByText(
      "The till is not available. Sign out and sign in again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
  });

  it("A4: a signed-out user is sent to sign-in and a buyer to the buyer home", async () => {
    const env = makeEnv({});
    setAuthServiceForTests(env.service);
    await renderRouter("./app", { initialUrl: "/pos/cart" });
    expect(await screen.findByLabelText("Email")).toBeTruthy();
    expect(screen).toHavePathname("/sign-in");
  });

  it("A5: a buyer on /pos/cart goes to the buyer home", async () => {
    const env = makeEnv({});
    seedStore(env.store, ACCOUNTS.buyer);
    setAuthServiceForTests(env.service);
    await renderRouter("./app", { initialUrl: "/pos/cart" });
    await waitFor(() => expect(screen).not.toHavePathname("/pos/cart"));
    expect(screen).not.toHavePathname("/pos");
  });

  it("A6: closing the shift empties the cart for the next shift", async () => {
    await mount();
    await addAll([["Milk tin", 2]]);
    await screen.findByText("Cart: 2 items");
    await press("Close shift");
    await fireEvent.changeText(
      screen.getByLabelText("Cash counted (GHS)"),
      "10",
    );
    await press("Continue");
    await press("Confirm and close shift");
    await screen.findByText("Open a shift");
    await fireEvent.changeText(
      screen.getByLabelText("Opening float (GHS)"),
      "5",
    );
    await press("Open shift");
    await screen.findByText("Shift open");
    expect(await screen.findByText("Cart: 0 items")).toBeTruthy();
    await press("View cart");
    expect(await screen.findByText("Your cart is empty")).toBeTruthy();
  });

  it("A7: sign-out and sign-in as cashier2 shows an empty cart and cart screen", async () => {
    const { db } = await mount();
    await addAll([["Milk tin"]]);
    await screen.findByText("Cart: 1 item");
    await act(async () =>
      db.applyServerRows("shifts", [
        { ...db.rows("shifts")[0]!, closed_at: NOW, counted_cash: 5000 },
      ]),
    );
    await press("Sign out");
    await screen.findByLabelText("Email");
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
    await act(async () => router.navigate("/pos/cart"));
    expect(await screen.findByText("Your cart is empty")).toBeTruthy();
  });
});

describe("B. lines, steppers and total", () => {
  it("B1: a line shows name, unit, price, stepper, line total, in order, with its label", async () => {
    await cartWith(null, [["Milk tin", 3]]);
    expect(screen.getByText("Cart").props.accessibilityRole).toBe("header");
    const group = screen.getByLabelText(
      "Milk tin, 400g tin, GHS 12.50 each, quantity 3, line total GHS 37.50",
    );
    expect(group).toBeTruthy();
    const texts = allText().split("\n");
    expect(texts).toEqual(
      expect.arrayContaining([
        "Milk tin",
        "400g tin",
        "GHS 12.50 each",
        "3",
        "GHS 37.50",
      ]),
    );
    expect(texts.indexOf("Milk tin")).toBeLessThan(texts.indexOf("400g tin"));
    expect(texts.indexOf("400g tin")).toBeLessThan(
      texts.indexOf("GHS 12.50 each"),
    );
    expect(texts.indexOf("GHS 12.50 each")).toBeLessThan(texts.indexOf("3"));
    expect(texts.indexOf("3")).toBeLessThan(texts.indexOf("GHS 37.50"));
    expect(screen.getByText("Milk tin").props.numberOfLines).toBe(3);
    expect(screen.getByLabelText("Quantity 3")).toBeTruthy();
    expect(screen.getByText("Total: GHS 37.50")).toBeTruthy();
  });

  it("B2: lines are in the order of first add and the total is exact (2505)", async () => {
    await cartWith(null, [["Pepper"], ["Milk tin", 2], ["Free gift", 4]]);
    // Pepper 1 x 5, Milk 2 x 1250, Free 4 x 0.
    const labels = screen
      .getAllByLabelText(/, quantity \d+, line total /)
      .map((n) => String(n.props.accessibilityLabel).split(",")[0]);
    // Order of first add: Pepper, Milk tin, Free gift.
    expect(labels).toEqual(["Pepper", "Milk tin", "Free gift"]);
    expect(screen.getByText("Total: GHS 25.05")).toBeTruthy();
    expect(screen.getAllByText("GHS 0.00").length).toBeGreaterThan(0);
  });

  it("B3: a cart of only free items shows GHS 0.00 and can be completed", async () => {
    const { db } = await cartWith(null, [["Free gift"]]);
    expect(screen.getByText("Total: GHS 0.00")).toBeTruthy();
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(db.rows("sale_lines")[0]!.charged_unit_price).toBe(0);
  });

  it("B4: + and - change the quantity and the total at once; - stops at 1", async () => {
    await cartWith(null, [["Milk tin"]]);
    expect(
      btn("Decrease quantity of Milk tin").props.accessibilityState,
    ).toEqual(expect.objectContaining({ disabled: true }));
    await press("Increase quantity of Milk tin");
    await press("Increase quantity of Milk tin");
    expect(screen.getByLabelText("Quantity 3")).toBeTruthy();
    expect(screen.getByText("Total: GHS 37.50")).toBeTruthy();
    await press("Decrease quantity of Milk tin");
    expect(screen.getByLabelText("Quantity 2")).toBeTruthy();
    expect(screen.getByText("Total: GHS 25.00")).toBeTruthy();
    await press("Decrease quantity of Milk tin");
    expect(screen.getByLabelText("Quantity 1")).toBeTruthy();
    // A press on a disabled stepper does nothing.
    await press("Decrease quantity of Milk tin");
    expect(screen.getByLabelText("Quantity 1")).toBeTruthy();
    expect(
      btn("Decrease quantity of Milk tin").props.accessibilityState.disabled,
    ).toBe(true);
    expect(screen.getByText("Total: GHS 12.50")).toBeTruthy();
  });

  it("B5: the maximum is 999: + is disabled, the text shows, 999 x 56000 is exact", async () => {
    await mount();
    await screen.findByLabelText(/^Rice,/);
    // Quantity 998 through the cart API (1 to 998 is the cart's own logic, see
    // cart.test.tsx), then one real press reaches 999.
    await act(async () => {
      mockLatestCart!.addItem({
        id: iid(4),
        name: "Rice",
        unit: "1kg bag",
        currentPrice: 56000,
      });
      mockLatestCart!.setQuantity(iid(4), 998);
    });
    await fireEvent.press(tileFor("Rice"));
    await openCart();
    expect(screen.getByText("Maximum 999 of one item")).toBeTruthy();
    expect(screen.getByLabelText("Quantity 999")).toBeTruthy();
    expect(
      btn("Increase quantity of Rice").props.accessibilityState.disabled,
    ).toBe(true);
    await press("Increase quantity of Rice");
    expect(screen.getByLabelText("Quantity 999")).toBeTruthy();
    expect(screen.getAllByText("GHS 559440.00")).toHaveLength(1);
    expect(screen.getByText("Total: GHS 559440.00")).toBeTruthy();
    await press("Decrease quantity of Rice");
    expect(screen.queryByText("Maximum 999 of one item")).toBeNull();
  });

  it("B6: there is no text field for the quantity", async () => {
    await cartWith(null, [["Milk tin"]]);
    const quantity = screen.getByLabelText("Quantity 1");
    expect(quantity.type).not.toBe("TextInput");
    expect(quantity.props.onChangeText).toBeUndefined();
    expect(screen.queryByLabelText("Payment reference (optional)")).toBeNull();
  });

  it("B7: Remove removes that line at once; the last line shows the empty state", async () => {
    const { db } = await cartWith(null, [["Milk tin", 2], ["Rice"]]);
    await press("Remove Milk tin");
    expect(screen.queryByLabelText(/^Milk tin/)).toBeNull();
    expect(screen.getByLabelText(/^Rice, .*GHS 560.00 each/)).toBeTruthy();
    expect(screen.getByText("Total: GHS 560.00")).toBeTruthy();
    await press("Remove Rice");
    expect(screen.getByText("Your cart is empty")).toBeTruthy();
    expect(screen.queryByText(/^Total:/)).toBeNull();
    expect(screen.queryByText("Payment method")).toBeNull();
    expect(btn("Back to items")).toBeTruthy();
    const complete = btn("Complete Sale");
    expect(complete.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(complete);
    expect(db.rows("sales")).toEqual([]);
    expect(crud(db)).toEqual([]);
  });

  it("B8: an empty cart on first open shows the same state", async () => {
    const { db } = await mount();
    await openCart();
    expect(screen.getByText("Your cart is empty")).toBeTruthy();
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(true);
    expect(db.rows("sales")).toEqual([]);
  });

  it("B9: a too-large total replaces the total with the alert and disables Complete Sale", async () => {
    await cartWith(null, [["Huge", 2]]);
    expect(screen.getByText("Too large")).toBeTruthy();
    const alert = screen.getByText(
      "The total is too large. Remove or reduce items.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(screen.queryByText(/^Total:/)).toBeNull();
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(true);
    await press("Decrease quantity of Huge");
    expect(screen.queryByText("Too large")).toBeNull();
    expect(screen.getByText("Total: GHS 90071992547409.91")).toBeTruthy();
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(false);
  });

  it("B10: two lines that are fine alone but too large together", async () => {
    await cartWith(null, [["Huge"], ["Huge two"]]);
    expect(screen.queryByText("Too large")).toBeNull();
    expect(
      screen.getByText("The total is too large. Remove or reduce items."),
    ).toBeTruthy();
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(true);
    await press("Remove Huge two");
    expect(screen.getByText("Total: GHS 90071992547409.91")).toBeTruthy();
  });
});

describe("C. payment method and reference", () => {
  it("C1: three radios in order, none selected, no reference field", async () => {
    await cartWith(null, [["Milk tin"]]);
    const group = screen.root!.queryAll(
      (n) => n.props.accessibilityRole === "radiogroup",
    );
    expect(group.length).toBeGreaterThan(0);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.props.accessibilityLabel)).toEqual([
      "Cash",
      "Card",
      "Mobile Money",
    ]);
    for (const r of radios)
      expect(r.props.accessibilityState.selected).toBe(false);
    expect(screen.queryByText(/^Paying by/)).toBeNull();
    expect(screen.queryByLabelText("Payment reference (optional)")).toBeNull();
  });

  it("C2: choosing moves the selection and shows Paying by in words", async () => {
    await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Card"));
    expect(screen.getByText("Paying by: Card")).toBeTruthy();
    expect(radio("Card").props.accessibilityState.selected).toBe(true);
    expect(radio("Cash").props.accessibilityState.selected).toBe(false);
    await fireEvent.press(radio("Mobile Money"));
    expect(screen.getByText("Paying by: Mobile Money")).toBeTruthy();
    expect(radio("Card").props.accessibilityState.selected).toBe(false);
    expect(radio("Mobile Money").props.accessibilityState.selected).toBe(true);
    await fireEvent.press(radio("Cash"));
    expect(screen.getByText("Paying by: Cash")).toBeTruthy();
  });

  it("C3: card and Mobile Money show the field with its props; cash does not", async () => {
    await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Cash"));
    expect(screen.queryByLabelText("Payment reference (optional)")).toBeNull();
    expect(screen.queryByText("Reference (optional)")).toBeNull();
    await fireEvent.press(radio("Card"));
    expect(screen.getByText("Reference (optional)")).toBeTruthy();
    expect(field().props).toEqual(
      expect.objectContaining({
        maxLength: 64,
        autoCapitalize: "none",
        autoCorrect: false,
        placeholder: "Card approval number",
        value: "",
      }),
    );
    await fireEvent.press(radio("Mobile Money"));
    expect(field().props.placeholder).toBe("Mobile Money transaction ID");
  });

  it("C4: switching card to Mobile Money keeps the text; cash clears it", async () => {
    await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "AB12");
    await fireEvent.press(radio("Mobile Money"));
    expect(field().props.value).toBe("AB12");
    await fireEvent.press(radio("Cash"));
    expect(screen.queryByLabelText("Payment reference (optional)")).toBeNull();
    await fireEvent.press(radio("Card"));
    expect(field().props.value).toBe("");
  });

  it("C5: no method shows Choose a payment method, writes nothing, keeps the cart", async () => {
    const { db, record } = await cartWith(null, [["Milk tin"]]);
    await press("Complete Sale");
    const alert = screen.getByText("Choose a payment method");
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(record).not.toHaveBeenCalled();
    expect(db.rows("sales")).toEqual([]);
    expect(screen.getByLabelText(/^Milk tin/)).toBeTruthy();
    await fireEvent.press(radio("Cash"));
    expect(screen.queryByText("Choose a payment method")).toBeNull();
  });

  it.each([
    ["  MM-77  ", "MM-77"],
    ["AB  CD", "AB  CD"],
    ["", null],
    ["   ", null],
    ["\t\t", null],
  ])("C6: reference %j is stored as %j", async (typed, stored) => {
    const { db } = await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Mobile Money"));
    await fireEvent.changeText(field(), typed);
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(db.rows("sales")[0]!.payment_reference).toBe(stored);
  });

  it("C7: a 70-character input is cut to 64", async () => {
    const { db } = await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "x".repeat(70));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(String(db.rows("sales")[0]!.payment_reference)).toHaveLength(64);
  });

  it("C8: a reference typed and then Cash chosen is never sent", async () => {
    const { db, record } = await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "SECRET-1");
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(record.mock.calls[0]![0].paymentReference).toBeNull();
    expect(db.rows("sales")[0]!.payment_reference).toBeNull();
    expect(db.rows("sales")[0]!.payment_method).toBe("cash");
  });
});

describe("D. Complete Sale", () => {
  it("D1: writes one sale and its lines, queues them, and shows the confirmation", async () => {
    const { db, layer, record, current, fetchSpy } = await cartWith(null, [
      ["Milk tin", 3],
      ["Pepper"],
    ]);
    await fireEvent.press(radio("Mobile Money"));
    await fireEvent.changeText(field(), "  MM-77  ");
    await press("Complete Sale");
    const done = await screen.findByText("Sale completed");
    expect(done.props.accessibilityRole).toBe("alert");
    expect(done.props.accessibilityLiveRegion).toBe("polite");
    expect(screen.getByText("Total: GHS 37.55")).toBeTruthy();
    expect(screen.getByText("Paid by Mobile Money")).toBeTruthy();
    expect(btn("New sale")).toBeTruthy();
    expect(screen.queryByText("offline")).toBeNull();
    expect(screen.queryByText(/refund|void/i)).toBeNull();

    expect(current).toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    const input = record.mock.calls[0]![0];
    expect(Object.keys(input).sort()).toEqual([
      "id",
      "lines",
      "paymentMethod",
      "paymentReference",
      "shiftId",
    ]);
    expect(input.shiftId).toBe(SHIFT_ID);
    expect(input.id).toMatch(UUID);
    expect(
      input.lines!.map((l) => [l.itemId, l.quantity, l.chargedUnitPrice]),
    ).toEqual([
      [iid(1), 3, 1250],
      [iid(2), 1, 5],
    ]);
    expect(Object.keys(input.lines![0]!).sort()).toEqual([
      "chargedUnitPrice",
      "id",
      "itemId",
      "quantity",
    ]);

    const sales = db.rows("sales");
    expect(sales).toHaveLength(1);
    expect(sales[0]).toEqual(
      expect.objectContaining({
        id: input.id,
        cashier_id: ACCOUNTS.cashier.id,
        shift_id: SHIFT_ID,
        device_time: NOW,
        payment_method: "mobile_money",
        payment_reference: "MM-77",
      }),
    );
    const lines = db.rows("sale_lines");
    expect(
      lines.map((l) => [
        l.id,
        l.sale_id,
        l.item_id,
        l.quantity,
        l.charged_unit_price,
      ]),
    ).toEqual([
      [input.lines![0]!.id, input.id, iid(1), 3, 1250],
      [input.lines![1]!.id, input.id, iid(2), 1, 5],
    ]);
    expect(crud(db).map((c) => `${c.op} ${c.tbl}`)).toEqual([
      "PUT sales",
      "PUT sale_lines",
      "PUT sale_lines",
    ]);
    expect(await layer.pendingCount()).toBe(3);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["Cash", "cash"],
    ["Card", "card"],
  ])("D2: %s is stored as %s", async (label, value) => {
    const { db } = await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio(label));
    await press("Complete Sale");
    await screen.findByText(`Paid by ${label}`);
    expect(db.rows("sales")[0]!.payment_method).toBe(value);
  });

  it("D3: the confirmation total is the stored sale, and the grid then shows Cart: 0 items", async () => {
    const { get } = await cartWith(null, [["Milk tin", 3]]);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Total: GHS 37.50");
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/[0-9a-f]{8}-[0-9a-f]{4}/)).toBeNull();
    await press("New sale");
    expect(await screen.findByText("Cart: 0 items")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("D4: works offline, with the fetch spy never called", async () => {
    const t = await mount({ offline: true });
    await addAll([["Milk tin"]]);
    await openCart();
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.layer.status().connected).toBe(false);
    expect(t.db.rows("sales")).toHaveLength(1);
    expect(await t.layer.pendingCount()).toBe(2);
    expect(t.fetchSpy).not.toHaveBeenCalled();
    // The sync header says Offline here (#35); the screen itself must not.
    expect(allText().replace(/^Offline$/m, "")).not.toMatch(/offline/i);
  });

  it("D5: two presses in one event give one sale", async () => {
    const { db, record, layer } = await cartWith(null, [
      ["Milk tin"],
      ["Pepper"],
    ]);
    await fireEvent.press(radio("Cash"));
    await pressTwice(btn("Complete Sale"));
    await screen.findByText("Sale completed");
    expect(record).toHaveBeenCalledTimes(1);
    expect(db.rows("sales")).toHaveLength(1);
    expect(db.rows("sale_lines")).toHaveLength(2);
    expect(await layer.pendingCount()).toBe(3);
  });

  it("D6: while the write runs the controls are disabled and the cart is still full", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.record.mockImplementationOnce(async (input) => {
      await gate;
      return t.layer.sales.record(input);
    });
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "R1");
    await pressOnce(btn("Complete Sale"));
    await waitFor(() =>
      expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(true),
    );
    for (const name of [
      "Increase quantity of Milk tin",
      "Decrease quantity of Milk tin",
      "Remove Milk tin",
    ])
      expect(btn(name).props.accessibilityState.disabled).toBe(true);
    for (const r of screen.getAllByRole("radio"))
      expect(r.props.accessibilityState.disabled).toBe(true);
    expect(field().props.editable).toBe(false);
    await press("Remove Milk tin");
    expect(screen.getByLabelText(/^Milk tin/)).toBeTruthy();
    await act(async () => release());
    await screen.findByText("Sale completed");
  });

  it("D7: a failed write keeps the cart, method and reference, shows the alert, and a retry sends the same ids", async () => {
    const t = await cartWith(null, [["Milk tin", 2], ["Pepper"]]);
    t.record.mockRejectedValueOnce(new Error("disk full"));
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "R9");
    await press("Complete Sale");
    const alert = await screen.findByText(
      "Could not complete the sale. Try again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(t.db.rows("sales")).toEqual([]);
    expect(screen.getByLabelText(/^Milk tin, .*quantity 2/)).toBeTruthy();
    expect(radio("Card").props.accessibilityState.selected).toBe(true);
    expect(field().props.value).toBe("R9");
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(false);
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.record).toHaveBeenCalledTimes(2);
    const [first, second] = t.record.mock.calls.map((c) => c[0]);
    expect(second!.id).toBe(first!.id);
    expect(second!.lines!.map((l) => l.id)).toEqual(
      first!.lines!.map((l) => l.id),
    );
    expect(new Set([first!.id, ...first!.lines!.map((l) => l.id)]).size).toBe(
      3,
    );
    expect(t.db.rows("sales")).toHaveLength(1);
    expect(t.db.rows("sales")[0]!.payment_reference).toBe("R9");
  });

  it("D8: ids survive a quantity change between a failure and the retry", async () => {
    const t = await cartWith(null, [["Milk tin"], ["Pepper"]]);
    t.record.mockRejectedValueOnce(new Error("x"));
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Could not complete the sale. Try again.");
    await press("Increase quantity of Milk tin");
    await press("Remove Pepper");
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    const [first, second] = t.record.mock.calls.map((c) => c[0]);
    expect(second!.id).toBe(first!.id);
    expect(second!.lines).toHaveLength(1);
    expect(second!.lines![0]!.id).toBe(first!.lines![0]!.id);
    expect(second!.lines![0]!.quantity).toBe(2);
    expect(t.db.rows("sale_lines")).toHaveLength(1);
  });

  it("D9: a DifferentUserError shows MSG.differentUser and writes nothing", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    t.record.mockRejectedValueOnce(new DifferentUserError());
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    expect(await screen.findByText(MSG.differentUser)).toBeTruthy();
    expect(t.db.rows("sales")).toEqual([]);
    expect(screen.getByLabelText(/^Milk tin/)).toBeTruthy();
  });

  it("D10: a ValidationError shows the generic text", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    t.record.mockRejectedValueOnce(
      new ValidationError([{ path: ["lines"], message: "nope" }]),
    );
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    expect(
      await screen.findByText("Could not complete the sale. Try again."),
    ).toBeTruthy();
    expect(screen.queryByText(/nope/)).toBeNull();
  });

  it("D11: a write that stored the sale but rejected, then a press, gives one row and Sale completed", async () => {
    const t = await cartWith(null, [["Milk tin", 2]]);
    t.record.mockImplementationOnce(async (input) => {
      await t.layer.sales.record(input);
      throw new Error("lost the answer");
    });
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Could not complete the sale. Try again.");
    expect(t.db.rows("sales")).toHaveLength(1);
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.db.rows("sales")).toHaveLength(1);
    expect(t.db.rows("sale_lines")).toHaveLength(1);
    expect(crud(t.db).map((c) => c.tbl)).toEqual(["sales", "sale_lines"]);
    expect(screen.getByText("Total: GHS 25.00")).toBeTruthy();
  });

  it("D12: Open a shift first when the fresh read is null, with the hook still open", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    t.current.mockResolvedValueOnce(null);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    const alert = await screen.findByText("Open a shift first");
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(t.record).not.toHaveBeenCalled();
    expect(t.db.rows("sales")).toEqual([]);
    expect(screen.getByLabelText(/^Milk tin/)).toBeTruthy();
    expect(btn("Complete Sale").props.accessibilityState.disabled).toBe(false);
  });

  it("D13: the sale's shift is the id of the fresh read", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    const other = {
      id: "30000000-0000-4000-8000-0000000000aa",
      openedAt: NOW,
      openingFloat: 0,
      closedAt: null,
      countedCash: null,
    };
    t.current.mockResolvedValueOnce(other);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.record.mock.calls[0]![0].shiftId).toBe(other.id);
  });

  it("D14: leaving the screen while the write runs loses and duplicates nothing", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const t = await cartWith(null, [["Milk tin"]]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.record.mockImplementationOnce(async (input) => {
      await gate;
      return t.layer.sales.record(input);
    });
    await fireEvent.press(radio("Cash"));
    await pressOnce(btn("Complete Sale"));
    await waitFor(() => expect(t.record).toHaveBeenCalledTimes(1));
    await press("Back to items");
    await screen.findByText(/^Cart: 1 item/);
    await act(async () => release());
    expect(await screen.findByText("Cart: 0 items")).toBeTruthy();
    expect(t.db.rows("sales")).toHaveLength(1);
    expect(t.db.rows("sale_lines")).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("D15: the sale holds what the cashier saw at the tap", async () => {
    const t = await cartWith(null, [["Milk tin", 2]]);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.record.mock.calls[0]![0].lines![0]).toEqual(
      expect.objectContaining({ quantity: 2, chargedUnitPrice: 1250 }),
    );
  });

  it("D16: a line keeps its first-add price and shows no warning when the price changes", async () => {
    const t = await mount();
    await addAll([["Milk tin"]]);
    await act(async () =>
      t.db.applyServerRows("item_price_state", [
        { id: iid(1), current_price: 9900, stock_state: "out" },
      ]),
    );
    await openCart();
    expect(
      screen.getByLabelText(/^Milk tin, 400g tin, GHS 12.50 each/),
    ).toBeTruthy();
    expect(allText()).not.toMatch(/out|changed|price changed|inactive|stock/i);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(t.db.rows("sale_lines")[0]!.charged_unit_price).toBe(1250);
  });
});

describe("E. sales are final", () => {
  it("E1: the port has only record and get and no screen edits or deletes the sale", async () => {
    const t = await cartWith(null, [["Milk tin"]]);
    expect(Object.keys(t.port.sales).sort()).toEqual([
      "get",
      "record",
      "watchDetail",
      "watchForShift",
    ]);
    // @ts-expect-error the port has no list
    expect(t.port.sales.list).toBeUndefined();
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(
      screen.getAllByRole("button").map((b) => b.props.accessibilityLabel),
    ).toEqual(["Share receipt", "New sale"]);
    const before = JSON.stringify({
      sales: t.db.snapshot().sales,
      lines: t.db.snapshot().sale_lines,
    });
    await press("New sale");
    await screen.findByText("Cart: 0 items");
    await press("View cart");
    await act(async () => router.navigate("/pos"));
    const after = JSON.stringify({
      sales: t.db.snapshot().sales,
      lines: t.db.snapshot().sale_lines,
    });
    expect(after).toBe(before);
    expect(allText()).not.toMatch(/refund|void/i);
  });

  it("E2: the cashier group has only /pos, /pos/cart and /pos/close-shift", () => {
    const root = path.join(__dirname, "../../app/(app)/(cashier)");
    const files = fs
      .readdirSync(root, { recursive: true })
      .map((f) => String(f).replace(/\\/g, "/"))
      .filter((f) => f.endsWith(".tsx"))
      .sort();
    expect(files).toEqual([
      "_layout.tsx",
      "pos/cart.tsx",
      "pos/change-password.tsx",
      "pos/close-shift.tsx",
      "pos/index.tsx",
      "pos/sales/[saleId].tsx",
      "pos/sales/index.tsx",
    ]);
  });

  it("E3: the confirmation has no refund or void text", async () => {
    await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(allText()).not.toMatch(/refund|void|edit|delete/i);
  });
});

describe("F. privacy and accessibility", () => {
  it("F1: the cart screen shows no cost, margin, stock or batch text, and only price-like digits", async () => {
    await cartWith(null, [["Milk tin", 3], ["Pepper"], ["Free gift"]]);
    await fireEvent.press(radio("Card"));
    await fireEvent.changeText(field(), "REF-123");
    const text = allText();
    expect(text).not.toMatch(
      /cost|margin|profit|expected|variance|stock|batch/i,
    );
    expect(text).not.toMatch(/\b(Low|Out)\b/);
    for (const line of text.split("\n")) {
      if (!/\d/.test(line)) continue;
      expect(line).toMatch(
        /^(GHS \d+\.\d{2}( each)?|Total: GHS \d+\.\d{2}|400g tin|\d{1,3}|Maximum 999 of one item|REF-123)$/,
      );
    }
  });

  it("F2: every button, stepper and radio is at least 48 dp high, and the scroll view handles taps", async () => {
    await cartWith(null, [["Milk tin"]]);
    const flat = (n: { props: { style?: unknown } }) =>
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("react-native").StyleSheet.flatten(n.props.style) ?? {};
    for (const n of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
    ]) {
      expect(flat(n).minHeight).toBeGreaterThanOrEqual(48);
    }
    for (const label of [
      "Decrease quantity of Milk tin",
      "Increase quantity of Milk tin",
      "Remove Milk tin",
    ]) {
      expect(flat(btn(label)).minWidth).toBeGreaterThanOrEqual(48);
    }
    expect(
      screen.root!.queryAll(
        (n) => n.props.keyboardShouldPersistTaps === "handled",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("F3: the screen reads in order: heading, lines, total, payment method, reference, Complete Sale", async () => {
    await cartWith(null, [["Milk tin"]]);
    await fireEvent.press(radio("Card"));
    const texts = allText().split("\n");
    const at = (s: string) => texts.findIndex((t) => t === s);
    const order = [
      at("Cart"),
      at("Milk tin"),
      at("Total: GHS 12.50"),
      at("Payment method"),
      at("Reference (optional)"),
      at("Complete Sale"),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("R. Share receipt", () => {
  const SHARED = { action: Share.sharedAction, activityType: undefined };
  const DISMISSED = { action: Share.dismissedAction, activityType: undefined };
  const EXPECTED = [
    "14 Nov 2026, 10:00",
    "Milk tin, 400g tin",
    "  3 x GHS 12.50 = GHS 37.50",
    "Pepper, sachet",
    "  1 x GHS 0.05 = GHS 0.05",
    "Total: GHS 37.55",
    "Paid by Mobile Money",
    "Thank you",
  ];
  async function confirmed(opts: { offline?: boolean } = {}) {
    const t = await mount(opts);
    await addAll([["Milk tin", 3], ["Pepper"]]);
    await openCart();
    await fireEvent.press(radio("Mobile Money"));
    await fireEvent.changeText(field(), "MM-77");
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    return t;
  }

  it("R1: the cart screen has no Share receipt; the confirmation has it between Paid by and New sale", async () => {
    await cartWith(null, [["Milk tin"]]);
    expect(screen.queryByRole("button", { name: "Share receipt" })).toBeNull();
    await fireEvent.press(radio("Cash"));
    await press("Complete Sale");
    await screen.findByText("Sale completed");
    expect(btn("Share receipt").props.accessibilityRole).toBe("button");
    const order = screen
      .queryAllByText(/Sale completed|^Total:|^Paid by|Share receipt|New sale/)
      .map((n) => [n.props.children].flat(5).join(""));
    expect(order).toEqual([
      "Sale completed",
      "Total: GHS 12.50",
      "Paid by Cash",
      "Share receipt",
      "New sale",
    ]);
    expect(allText()).not.toMatch(
      /cost|margin|profit|expected|variance|stock|batch/i,
    );
  });

  it("R2: shares the exact receipt once, with only a message, and writes nothing", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue(SHARED);
    const t = await confirmed();
    const before = JSON.stringify(t.db.snapshot());
    await press("Share receipt");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual([{ message: EXPECTED.join("\n") }]);
    expect(JSON.stringify(t.db.snapshot())).toBe(before);
    expect(await t.layer.pendingCount()).toBe(3);
    const { message } = spy.mock.calls[0]![0] as { message: string };
    expect(message).not.toMatch(/MM-77|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(screen.getByText("Total: GHS 37.55")).toBeTruthy();
  });

  it("R3: works offline with the fetch spy never called", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue(SHARED);
    const t = await confirmed({ offline: true });
    await press("Share receipt");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(t.fetchSpy).not.toHaveBeenCalled();
    expect(allText().replace(/^Offline$/m, "")).not.toMatch(/offline/i);
  });

  it("R4: disabled while the sheet is open, a double tap shares once, enabled again after", async () => {
    let finish: (v: typeof SHARED) => void = () => {};
    const spy = jest.spyOn(Share, "share").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await confirmed();
    await pressTwice(btn("Share receipt"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(btn("Share receipt").props.accessibilityState.disabled).toBe(true);
    await act(async () => finish(SHARED));
    expect(btn("Share receipt").props.accessibilityState.disabled).toBe(false);
  });

  it("R5: dismissing shows nothing and the same receipt can be shared again", async () => {
    const spy = jest.spyOn(Share, "share").mockResolvedValue(DISMISSED);
    await confirmed();
    await press("Share receipt");
    expect(screen.queryByText(/Could not share/)).toBeNull();
    expect(btn("Share receipt").props.accessibilityState.disabled).toBe(false);
    await press("Share receipt");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1]).toEqual(spy.mock.calls[0]);
  });

  it("R6: a rejected share shows the alert, keeps the confirmation, and can be retried", async () => {
    const spy = jest.spyOn(Share, "share").mockRejectedValue(new Error("no"));
    await confirmed();
    await press("Share receipt");
    const alert = await screen.findByText(
      "Could not share the receipt. Try again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(screen.getByText("Sale completed")).toBeTruthy();
    expect(btn("Share receipt").props.accessibilityState.disabled).toBe(false);
    spy.mockResolvedValue(SHARED);
    await press("Share receipt");
    expect(screen.queryByText(/Could not share/)).toBeNull();
  });

  it("R7: after New sale there is no Share receipt and no trace of the receipt", async () => {
    jest.spyOn(Share, "share").mockResolvedValue(SHARED);
    await confirmed();
    await press("Share receipt");
    await press("New sale");
    await screen.findByText("Cart: 0 items");
    await press("View cart");
    await waitFor(() => expect(screen).toHavePathname("/pos/cart"));
    expect(screen.queryByRole("button", { name: "Share receipt" })).toBeNull();
    expect(allText()).not.toMatch(/Thank you|Milk tin|Share receipt/);
  });
});
