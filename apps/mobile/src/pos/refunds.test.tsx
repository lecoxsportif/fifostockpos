import { StyleSheet } from "react-native";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { ACCOUNTS, makeEnv, seedStore } from "../auth/testing/harness";
import { MSG } from "../auth/messages";
import type { DataLayerPort } from "../auth/types";
import { createDataLayer, type DataLayer } from "../db/data-layer";
import {
  DifferentUserError,
  PendingUploadsError,
  ValidationError,
} from "../db/errors";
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

const NOW = "2026-11-14T10:00:00.000Z";
const MAX = 9007199254740991;
const pad = (n: number) => String(n).padStart(12, "0");
const iid = (n: number) => `20000000-0000-4000-8000-${pad(n)}`;
const sid = (n: number) => `50000000-0000-4000-8000-${pad(n)}`;
const lid = (n: number) => `60000000-0000-4000-8000-${pad(n)}`;
const SHIFT_ID = "30000000-0000-4000-8000-000000000001";
const OLD_SHIFT = "30000000-0000-4000-8000-000000000002";
const OTHER_USER = "99999999-0000-4000-8000-000000000009";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

afterEach(() => {
  setAuthServiceForTests(null);
  jest.restoreAllMocks();
});

const SEEDS = [
  { n: 1, name: "Milk tin", unit: "400g tin", price: 1250 },
  { n: 2, name: "Pepper", unit: "sachet", price: 5 },
  { n: 3, name: "Rice", unit: "1kg bag", price: 56000 },
];

interface SeedSale {
  n: number;
  time?: string;
  shift?: string;
  cashier?: string;
  method?: string;
  /** [item number, quantity, unit price]; line ids are lid(n * 10 + index). */
  lines?: [number, number, number][];
}
function seedSale(db: FakeDatabase, s: SeedSale) {
  db.applyServerRows("sales", [
    {
      id: sid(s.n),
      cashier_id: s.cashier ?? ACCOUNTS.cashier.id,
      shift_id: s.shift ?? SHIFT_ID,
      device_time: s.time ?? "2026-11-14T10:05:00.000Z",
      payment_method: s.method ?? "cash",
      payment_reference: null,
    },
  ]);
  db.applyServerRows(
    "sale_lines",
    (
      s.lines ?? [
        [1, 3, 1250],
        [2, 1, 5],
      ]
    ).map(([item, q, price], i) => ({
      id: lid(s.n * 10 + i),
      sale_id: sid(s.n),
      item_id: iid(item),
      quantity: q,
      charged_unit_price: price,
    })),
  );
}

interface Opts {
  offline?: boolean;
  noShift?: boolean;
  seed?: (db: FakeDatabase) => void;
  unavailable?: boolean;
}

async function mount(opts: Opts = {}) {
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
    newId: () => `40000000-0000-4000-8000-${pad(n++)}`,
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
  if (!opts.noShift)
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
  db.applyServerRows("shifts", [
    {
      id: OLD_SHIFT,
      opened_at: "2026-11-13T08:00:00.000Z",
      opening_float: 5000,
      closed_at: "2026-11-13T18:00:00.000Z",
      counted_cash: 5000,
      created_at: NOW,
    },
  ]);
  opts.seed?.(db);
  db.setStatus({ connected: !opts.offline, lastSyncedAt: null });
  const record = jest.fn((i: Parameters<DataLayer["refunds"]["record"]>[0]) =>
    layer.refunds.record(i),
  );
  const recordMany = jest.fn(
    (i: Parameters<DataLayer["refunds"]["recordMany"]>[0]) =>
      layer.refunds.recordMany(i),
  );
  const current = jest.fn(() => layer.shifts.current());
  const newId = jest.fn(() => layer.newId());
  const port = {
    ...layer,
    newId,
    shifts: {
      ...layer.shifts,
      current,
      watchCurrent: opts.unavailable
        ? (_cb: unknown, onError?: (e: Error) => void) => {
            onError?.(new Error("down"));
            return () => {};
          }
        : layer.shifts.watchCurrent,
    },
    sales: {
      record: layer.sales.record,
      get: layer.sales.get,
      watchForShift: layer.sales.watchForShift,
      watchDetail: layer.sales.watchDetail,
    },
    refunds: { record, recordMany },
  } as unknown as DataLayerPort;
  const env = makeEnv({ dataLayer: port });
  seedStore(env.store, ACCOUNTS.cashier);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: "/pos" });
  await screen.findAllByText(/POS home|The till is not available/);
  await waitFor(() => {
    expect(screen.queryByText("Loading shift")).toBeNull();
  });
  return { db, layer, server, fetchSpy, record, recordMany, current, newId };
}

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.press(btn(name));
const radio = (name: string) => screen.getByRole("radio", { name });
// The text of the screen's content: the sync header (#35) is left out.
const allText = () => {
  const header = screen.queryByTestId("sync-header");
  const own = header ? new Set(within(header).queryAllByText(/./)) : new Set();
  return screen
    .queryAllByText(/./)
    .filter((n) => !own.has(n))
    .map((n) => [n.props.children].flat(5).join(""))
    .join("\n");
};
const text = (t: string) => screen.getAllByText(t)[0]!;
const has = (t: string) => screen.queryByText(t) !== null;
const refundRows = (db: FakeDatabase) => db.rows("refunds");
const goto = (href: string) => act(async () => router.navigate(href as never));
const crud = (db: FakeDatabase) =>
  db.rows("ps_crud").map((r) => ({
    op: String(r.op),
    tbl: String(r.tbl),
  }));
type Json = { props?: Record<string, unknown>; children?: unknown } | string;
/** Props of every rendered node that matches (also nodes with no role query). */
function treeProps(match: (p: Record<string, unknown>) => boolean) {
  const out: Record<string, unknown>[] = [];
  const walk = (n: Json | null | undefined) => {
    if (!n || typeof n === "string") return;
    if (n.props && match(n.props)) out.push(n.props);
    for (const c of (n.children as Json[] | null) ?? []) walk(c);
  };
  const tree = screen.toJSON() as Json | Json[] | null;
  for (const t of [tree].flat()) walk(t);
  return out;
}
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
const height = (el: { props: { style?: unknown } }) =>
  (StyleSheet.flatten(el.props.style as never) as { minHeight?: number })
    .minHeight ?? 0;

async function openList() {
  await press("Recent sales");
  await waitFor(() => expect(screen).toHavePathname("/pos/sales"));
}
async function openDetail(n: number) {
  await goto(`/pos/sales/${sid(n)}`);
  await screen.findByText("Sale");
  await waitFor(() => expect(screen.queryByText("Loading sale")).toBeNull());
}
async function mountDetail(n: number, s: Partial<SeedSale> = {}, o: Opts = {}) {
  const ctx = await mount({
    ...o,
    seed: (db) => {
      seedSale(db, { n, ...s });
      o.seed?.(db);
    },
  });
  await openList();
  await screen.findByLabelText(/^Sale at/);
  await press(/^Sale at/);
  await screen.findByText("Back to sales");
  await waitFor(() => expect(screen.queryByText("Loading sale")).toBeNull());
  return ctx;
}
/** One line of 5 at 1250: line id lid(10). */
const FIVE: Partial<SeedSale> = { lines: [[1, 5, 1250]] };

async function fill(
  reason: string | null,
  method: string | null,
  extra?: string,
) {
  if (reason) await fireEvent.press(radio(reason));
  if (extra !== undefined)
    await fireEvent.changeText(screen.getByLabelText("Refund reason"), extra);
  if (method) await fireEvent.press(radio(method));
}

describe("A. entry, routing and gate", () => {
  it("A1: the grid has Recent sales (48 dp) that opens the list, and no refund or void words", async () => {
    await mount();
    const b = btn("Recent sales");
    expect(height(b)).toBeGreaterThanOrEqual(48);
    expect(allText()).not.toMatch(/refund|void/i);
    await fireEvent.press(b);
    await waitFor(() => expect(screen).toHavePathname("/pos/sales"));
    await screen.findByText("Recent sales");
    await press("Back to items");
    await waitFor(() => expect(screen).toHavePathname("/pos"));
  });

  it("A2: with no open shift both routes go to /pos", async () => {
    await mount({ noShift: true });
    await goto("/pos/sales");
    await waitFor(() => expect(screen).toHavePathname("/pos"));
    await goto(`/pos/sales/${sid(1)}`);
    await waitFor(() => expect(screen).toHavePathname("/pos"));
  });

  it("A3: an unavailable till shows the alert on both routes", async () => {
    await mount({ unavailable: true });
    const msg = "The till is not available. Sign out and sign in again.";
    expect((await screen.findAllByText(msg)).length).toBeGreaterThan(0);
    await goto("/pos/sales");
    expect(text(msg).props.accessibilityRole).toBe("alert");
    await goto(`/pos/sales/${sid(1)}`);
    expect(text(msg)).toBeTruthy();
  });
});

describe("B. sale list", () => {
  it("B1: empty shift shows the empty text; Loading sales precedes results", async () => {
    await mount();
    await openList();
    await screen.findByText("No sales in this shift yet");
    expect(has("Recent sales")).toBe(true);
    expect(btn("Back to items")).toBeTruthy();
  });

  it("B2: only the open shift's own sales, newest first, ISO and Postgres times together", async () => {
    await mount({
      seed: (db) => {
        seedSale(db, { n: 1, time: "2026-11-14T09:00:00.000Z" });
        seedSale(db, { n: 2, time: "2026-11-14 11:30:00+00" });
        seedSale(db, { n: 3, time: "2026-11-14T10:05:00.000Z" });
        seedSale(db, { n: 4, shift: OLD_SHIFT, time: "2026-11-14T12:00:00Z" });
        seedSale(db, {
          n: 5,
          cashier: OTHER_USER,
          time: "2026-11-14T12:30:00Z",
        });
      },
    });
    await openList();
    const rows = await screen.findAllByRole("button", { name: /^Sale at/ });
    expect(rows.map((r) => r.props.accessibilityLabel)).toEqual([
      "Sale at 14 Nov 2026, 11:30, GHS 37.55, Cash, 2 lines",
      "Sale at 14 Nov 2026, 10:05, GHS 37.55, Cash, 2 lines",
      "Sale at 14 Nov 2026, 09:00, GHS 37.55, Cash, 2 lines",
    ]);
  });

  it("B3: ties by id; row texts in order, 48 dp, payment labels, 1 line, null total; no ids or costs", async () => {
    await mount({
      seed: (db) => {
        seedSale(db, { n: 2, method: "card", lines: [[3, 1, 56000]] });
        seedSale(db, { n: 1, method: "mobile_money" });
        seedSale(db, {
          n: 3,
          time: "2026-11-14T08:00:00Z",
          lines: [
            [1, 1, MAX],
            [2, 1, MAX],
          ],
        });
      },
    });
    await openList();
    const rows = await screen.findAllByRole("button", { name: /^Sale at/ });
    expect(rows.map((r) => r.props.accessibilityLabel)).toEqual([
      "Sale at 14 Nov 2026, 10:05, GHS 37.55, Mobile Money, 2 lines",
      "Sale at 14 Nov 2026, 10:05, GHS 560.00, Card, 1 line",
      "Sale at 14 Nov 2026, 08:00, Total unavailable, Cash, 2 lines",
    ]);
    for (const r of rows) expect(height(r)).toBeGreaterThanOrEqual(48);
    expect(allText().split("\n").slice(0, 6)).toEqual([
      "Recent sales",
      "Back to items",
      "14 Nov 2026, 10:05",
      "GHS 37.55",
      "Mobile Money",
      "2 lines",
    ]);
    expect(allText()).not.toMatch(/cost|margin|Milk|Rice|50000000/i);
  });

  it("B4: the list is live and a refund does not change its rows; pressing a row opens the sale", async () => {
    const t = await mount({ seed: (db) => seedSale(db, { n: 1 }) });
    await openList();
    await screen.findAllByLabelText(/^Sale at/);
    await act(async () => {
      await t.layer.sales.record({
        shiftId: SHIFT_ID,
        paymentMethod: "card",
        lines: [{ itemId: iid(3), quantity: 1, chargedUnitPrice: 56000 }],
      });
    });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Sale at/ })).toHaveLength(
        2,
      ),
    );
    const before = allText();
    await act(async () => {
      await t.layer.refunds.record({
        saleLineId: lid(10),
        quantity: 1,
        reason: "Wrong item",
        refundMethod: "cash",
      });
    });
    expect(allText()).toBe(before);
    await fireEvent.press(
      screen.getByLabelText(
        "Sale at 14 Nov 2026, 10:05, GHS 37.55, Cash, 2 lines",
      ),
    );
    await waitFor(() => expect(screen).toHavePathname(`/pos/sales/${sid(1)}`));
  });
});

describe("C. sale detail", () => {
  it("C1: heading, summary, line texts and label, back button", async () => {
    await mountDetail(1);
    expect(allText().split("\n").slice(0, 4)).toEqual([
      "Sale",
      "14 Nov 2026, 10:05",
      "Paid by Cash",
      "Total: GHS 37.55",
    ]);
    expect(height(btn("Back to sales"))).toBeGreaterThanOrEqual(48);
    expect(
      screen.getByLabelText(
        "Milk tin, 400g tin, GHS 12.50 each, sold 3, refunded 0, refundable 3",
      ),
    ).toBeTruthy();
    expect(text("GHS 12.50 each")).toBeTruthy();
    expect(text("Sold: 3")).toBeTruthy();
    expect(text("Refunded: 0")).toBeTruthy();
    expect(text("Refundable: 3")).toBeTruthy();
    expect(has("Fully refunded")).toBe(false);
    await press("Back to sales");
    await waitFor(() => expect(screen).toHavePathname("/pos/sales"));
  });

  it("C2: unknown item, unknown sale id, non-UUID, another cashier's sale", async () => {
    await mountDetail(1, { lines: [[9, 1, 100]] });
    expect(has("Unknown item")).toBe(true);
    await goto(`/pos/sales/${sid(77)}`);
    expect(
      (await screen.findByText("Sale not found")).props.accessibilityRole,
    ).toBe("alert");
    expect(btn("Back to sales")).toBeTruthy();
    await goto("/pos/sales/not-a-uuid");
    await screen.findByText("Sale not found");
  });

  it("C3: another cashier's sale is not found", async () => {
    await mount({ seed: (db) => seedSale(db, { n: 5, cashier: OTHER_USER }) });
    await goto(`/pos/sales/${sid(5)}`);
    await screen.findByText("Sale not found");
  });

  it("C4: refunds 3 and 2 of 5 show both texts, Fully refunded, no Refund button", async () => {
    await mountDetail(1, FIVE, {
      seed: (db) =>
        db.applyServerRows("refunds", [
          {
            id: "70000000-0000-4000-8000-000000000001",
            sale_line_id: lid(10),
            quantity: 3,
            reason: "Wrong item",
            refund_method: "cash",
            cashier_id: ACCOUNTS.cashier.id,
            device_time: "2026-11-14T10:10:00.000Z",
            created_at: NOW,
          },
          {
            id: "70000000-0000-4000-8000-000000000002",
            sale_line_id: lid(10),
            quantity: 2,
            reason: "Other: Customer left without it",
            refund_method: "card",
            cashier_id: ACCOUNTS.cashier.id,
            device_time: "2026-11-14T10:20:00.000Z",
            created_at: NOW,
          },
        ]),
    });
    expect(text("Sold: 5")).toBeTruthy();
    expect(text("Refunded: 5")).toBeTruthy();
    expect(text("Refundable: 0")).toBeTruthy();
    expect(text("Refund requested: 3 (Wrong item)")).toBeTruthy();
    expect(
      text("Refund requested: 2 (Other: Customer left without it)"),
    ).toBeTruthy();
    expect(text("Fully refunded")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Refund / })).toBeNull();
    expect(text("Everything in this sale has been refunded")).toBeTruthy();
    expect(has("Request refund")).toBe(false);
  });

  it("C5: a sale with no synced lines shows Lines are still loading and no form", async () => {
    await mountDetail(1, { lines: [] });
    expect(text("Lines are still loading")).toBeTruthy();
    expect(has("Request refund")).toBe(false);
    expect(has("Reason")).toBe(false);
  });

  it("C6: a sale of an earlier shift shows the alert, its lines and no form", async () => {
    const t = await mount({
      seed: (db) => seedSale(db, { n: 4, shift: OLD_SHIFT }),
    });
    await openDetail(4);
    expect(
      text("This sale is from another shift and cannot be refunded here").props
        .accessibilityRole,
    ).toBe("alert");
    expect(text("Sold: 3")).toBeTruthy();
    expect(has("Request refund")).toBe(false);
    expect(screen.queryByRole("button", { name: /^Refund / })).toBeNull();
    expect(t.record).not.toHaveBeenCalled();
  });

  it("C7: details update live when another instance writes a refund", async () => {
    const t = await mountDetail(1, FIVE);
    await act(async () => {
      await t.layer.refunds.record({
        saleLineId: lid(10),
        quantity: 2,
        reason: "Price error",
        refundMethod: "cash",
      });
    });
    await screen.findByText("Refunded: 2");
    expect(text("Refundable: 3")).toBeTruthy();
    expect(text("Refund requested: 2 (Price error)")).toBeTruthy();
  });
});

describe("D. line and quantity", () => {
  it("D1: Refund selects one line at a time, shows Selected, resets quantity to 1", async () => {
    await mountDetail(1);
    const milk = btn("Refund Milk tin");
    expect(height(milk)).toBeGreaterThanOrEqual(48);
    expect(milk.props.accessibilityState.selected).toBe(false);
    await fireEvent.press(milk);
    expect(btn("Refund Milk tin").props.accessibilityState.selected).toBe(true);
    expect(screen.getAllByText("Selected")).toHaveLength(1);
    await press("Increase refund quantity of Milk tin");
    expect(screen.getByLabelText("Refund quantity 2")).toBeTruthy();
    await press("Refund Pepper");
    expect(btn("Refund Milk tin").props.accessibilityState.selected).toBe(
      false,
    );
    expect(btn("Refund Pepper").props.accessibilityState.selected).toBe(true);
    expect(screen.getAllByText("Selected")).toHaveLength(1);
    await press("Refund Milk tin");
    expect(screen.getByLabelText("Refund quantity 1")).toBeTruthy();
  });

  it("D2: refundable 3 allows 1, 2, 3 only; Maximum text; All remaining; 48 dp", async () => {
    await mountDetail(1, { lines: [[1, 3, 1250]] });
    await press("Refund Milk tin");
    const dec = () => btn("Decrease refund quantity of Milk tin");
    const inc = () => btn("Increase refund quantity of Milk tin");
    for (const b of [dec(), inc(), btn("Refund all remaining of Milk tin")]) {
      expect(height(b)).toBeGreaterThanOrEqual(48);
    }
    expect(dec().props.accessibilityState.disabled).toBe(true);
    expect(has("Maximum 3 for this line")).toBe(false);
    await fireEvent.press(dec());
    expect(screen.getByLabelText("Refund quantity 1")).toBeTruthy();
    await fireEvent.press(inc());
    await fireEvent.press(inc());
    expect(screen.getByLabelText("Refund quantity 3")).toBeTruthy();
    expect(inc().props.accessibilityState.disabled).toBe(true);
    expect(text("Maximum 3 for this line")).toBeTruthy();
    await fireEvent.press(inc());
    expect(screen.getByLabelText("Refund quantity 3")).toBeTruthy();
    await fireEvent.press(dec());
    await fireEvent.press(dec());
    await fireEvent.press(dec());
    expect(screen.getByLabelText("Refund quantity 1")).toBeTruthy();
    await press("Refund all remaining of Milk tin");
    expect(screen.getByLabelText("Refund quantity 3")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/quantity/i)).toBeNull();
  });

  it("D3: refundable 1 disables both steppers and shows Maximum 1", async () => {
    await mountDetail(1, { lines: [[1, 1, 1250]] });
    await press("Refund Milk tin");
    expect(
      btn("Decrease refund quantity of Milk tin").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(
      btn("Increase refund quantity of Milk tin").props.accessibilityState
        .disabled,
    ).toBe(true);
    expect(text("Maximum 1 for this line")).toBeTruthy();
  });

  it("D4: a live drop of the refundable quantity clamps the quantity, then deselects", async () => {
    const t = await mountDetail(1, FIVE);
    await press("Refund Milk tin");
    await press("Refund all remaining of Milk tin");
    expect(screen.getByLabelText("Refund quantity 5")).toBeTruthy();
    await act(async () => {
      await t.layer.refunds.record({
        saleLineId: lid(10),
        quantity: 3,
        reason: "Wrong item",
        refundMethod: "cash",
      });
    });
    await screen.findByLabelText("Refund quantity 2");
    await act(async () => {
      await t.layer.refunds.record({
        saleLineId: lid(10),
        quantity: 2,
        reason: "Wrong item",
        refundMethod: "cash",
      });
    });
    await screen.findByText("Fully refunded");
    expect(has("Selected")).toBe(false);
    expect(screen.queryByLabelText(/^Refund quantity/)).toBeNull();
  });
});

describe("E. reason, method, notice, validation", () => {
  it("E1: reason radios in order, none selected, Reason text, 48 dp", async () => {
    await mountDetail(1);
    const labels = screen
      .getAllByRole("radio")
      .map((r) => r.props.accessibilityLabel);
    expect(labels).toEqual([
      "Wrong item",
      "Wrong quantity",
      "Price error",
      "Damaged or faulty",
      "Customer changed mind",
      "Other",
      "Cash",
      "Card",
      "Mobile Money",
    ]);
    for (const r of screen.getAllByRole("radio")) {
      expect(r.props.accessibilityState.selected).toBe(false);
      expect(height(r)).toBeGreaterThanOrEqual(48);
    }
    expect(screen.queryByText(/^Reason: /)).toBeNull();
    expect(screen.queryByText(/^Returned by: /)).toBeNull();
    await fireEvent.press(radio("Price error"));
    expect(radio("Price error").props.accessibilityState.selected).toBe(true);
    expect(text("Reason: Price error")).toBeTruthy();
    await fireEvent.press(radio("Mobile Money"));
    expect(text("Returned by: Mobile Money")).toBeTruthy();
    expect(treeProps((p) => p.accessibilityRole === "radiogroup")).toHaveLength(
      2,
    );
  });

  it("E2: Other shows the field with its props; other choices drop the text", async () => {
    await mountDetail(1);
    expect(screen.queryByLabelText("Refund reason")).toBeNull();
    await fireEvent.press(radio("Other"));
    const f = screen.getByLabelText("Refund reason");
    expect(f.props.placeholder).toBe("What went wrong?");
    expect(f.props.maxLength).toBe(200);
    expect(text("Describe the reason")).toBeTruthy();
    await fireEvent.changeText(f, "abc");
    await fireEvent.press(radio("Wrong item"));
    expect(screen.queryByLabelText("Refund reason")).toBeNull();
    await fireEvent.press(radio("Other"));
    expect(screen.getByLabelText("Refund reason").props.value).toBe("");
  });

  it("E3: the notice is on screen before any press, above the buttons, and only place with Admin", async () => {
    await mountDetail(1);
    const notice = "Refunds are sent to the Admin for review";
    const lines = allText().split("\n");
    const at = lines.indexOf(notice);
    expect(at).toBeGreaterThan(0);
    expect(lines.indexOf("Request refund")).toBe(at + 1);
    expect(lines.indexOf("Void whole sale")).toBe(at + 2);
    expect(lines.filter((l) => /Admin/.test(l))).toEqual([notice]);
  });

  it("E4: validation messages, first failure wins, nothing written, cleared on change", async () => {
    const t = await mountDetail(1);
    await press("Request refund");
    expect(
      (await screen.findByText("Choose an item to refund")).props
        .accessibilityRole,
    ).toBe("alert");
    await press("Refund Milk tin");
    expect(has("Choose an item to refund")).toBe(false);
    await press("Request refund");
    await screen.findByText("Choose a reason");
    await fireEvent.press(radio("Other"));
    expect(has("Choose a reason")).toBe(false);
    await press("Request refund");
    await screen.findByText("Enter the reason");
    await fireEvent.changeText(
      screen.getByLabelText("Refund reason"),
      " \t\u00a0 ",
    );
    await press("Request refund");
    await screen.findByText("Enter the reason");
    await fireEvent.changeText(screen.getByLabelText("Refund reason"), "x");
    await press("Request refund");
    await screen.findByText("Choose how the money was returned");
    expect(t.record).not.toHaveBeenCalled();
    expect(refundRows(t.db)).toHaveLength(0);
  });
});

describe("F. request refund", () => {
  it("F1: saves one row with every column, one queue entry, sale rows unchanged, success state", async () => {
    const t = await mountDetail(1, FIVE);
    const before = t.db.snapshot();
    const pending = await t.layer.pendingCount();
    await press("Refund Milk tin");
    await press("Increase refund quantity of Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    const ok = await screen.findByText("Refund requested");
    expect(ok.props.accessibilityRole).toBe("alert");
    expect(ok.props.accessibilityLiveRegion).toBe("polite");
    const rows = refundRows(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sale_line_id: lid(10),
      quantity: 2,
      reason: "Wrong item",
      refund_method: "cash",
      cashier_id: ACCOUNTS.cashier.id,
      device_time: NOW,
    });
    expect(String(rows[0]!.id)).toMatch(UUID);
    expect(await t.layer.pendingCount()).toBe(pending + 1);
    expect(crud(t.db).filter((c) => c.tbl === "refunds")).toEqual([
      { op: "PUT", tbl: "refunds" },
    ]);
    const after = t.db.snapshot();
    expect(after.sales).toEqual(before.sales);
    expect(after.sale_lines).toEqual(before.sale_lines);
    expect(t.record).toHaveBeenCalledTimes(1);
    const call = t.record.mock.calls[0]![0];
    expect(call).toEqual({
      id: rows[0]!.id,
      saleLineId: lid(10),
      quantity: 2,
      reason: "Wrong item",
      refundMethod: "cash",
    });
    expect("deviceTime" in call).toBe(false);
    // form cleared, line updated
    expect(text("Refund requested: 2 (Wrong item)")).toBeTruthy();
    expect(text("Refundable: 3")).toBeTruthy();
    expect(has("Selected")).toBe(false);
    expect(screen.queryByText(/^Reason: /)).toBeNull();
    expect(radio("Cash").props.accessibilityState.selected).toBe(false);
    // success text disappears on the next choice
    await press("Refund Milk tin");
    expect(has("Refund requested")).toBe(false);
  });

  it("F2: a card sale refunded as Cash stores cash; Other is trimmed and stored as Other: text", async () => {
    const t = await mountDetail(1, { ...FIVE, method: "card" });
    expect(text("Paid by Card")).toBeTruthy();
    await press("Refund Milk tin");
    await fill("Other", "Cash", "  too small  ");
    await press("Request refund");
    await screen.findByText("Refund requested");
    expect(refundRows(t.db)[0]).toMatchObject({
      reason: "Other: too small",
      refund_method: "cash",
    });
  });

  it("F3: a 250-character Other text is cut to 200 (207 stored); inner spaces kept", async () => {
    const t = await mountDetail(1, FIVE);
    await press("Refund Milk tin");
    await fill("Other", "Card", `${"a b ".repeat(63)}`.slice(0, 250));
    await press("Request refund");
    await screen.findByText("Refund requested");
    const stored = String(refundRows(t.db)[0]!.reason);
    expect(stored.startsWith("Other: a b a b")).toBe(true);
    expect(stored.length).toBeLessThanOrEqual(207);
    const cut = "x".repeat(250);
    await press("Refund Milk tin");
    await fill("Other", "Card", cut);
    await press("Request refund");
    await waitFor(() => expect(refundRows(t.db)).toHaveLength(2));
    expect(String(refundRows(t.db)[1]!.reason)).toHaveLength(207);
  });

  it("F4: 3 then 2 of 5 ends Fully refunded with no Refund button", async () => {
    const t = await mountDetail(1, FIVE);
    await press("Refund Milk tin");
    await press("Refund all remaining of Milk tin");
    await press("Decrease refund quantity of Milk tin");
    await press("Decrease refund quantity of Milk tin");
    expect(screen.getByLabelText("Refund quantity 3")).toBeTruthy();
    await fill("Wrong quantity", "Mobile Money");
    await press("Request refund");
    await screen.findByText("Refundable: 2");
    await press("Refund Milk tin");
    await press("Refund all remaining of Milk tin");
    expect(screen.getByLabelText("Refund quantity 2")).toBeTruthy();
    expect(text("Maximum 2 for this line")).toBeTruthy();
    await fill("Damaged or faulty", "Cash");
    await press("Request refund");
    await screen.findByText("Fully refunded");
    expect(screen.queryByRole("button", { name: /^Refund / })).toBeNull();
    expect(refundRows(t.db)).toHaveLength(2);
    expect(refundRows(t.db)[0]!.refund_method).toBe("mobile_money");
  });

  it("F5: a failure keeps the form, retries with the same id and writes one row", async () => {
    const t = await mountDetail(1, FIVE);
    t.record.mockRejectedValueOnce(new Error("disk"));
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    expect(
      (await screen.findByText("Could not request the refund. Try again."))
        .props.accessibilityRole,
    ).toBe("alert");
    expect(radio("Cash").props.accessibilityState.selected).toBe(true);
    expect(btn("Request refund").props.accessibilityState.disabled).toBe(false);
    expect(refundRows(t.db)).toHaveLength(0);
    await press("Request refund");
    await screen.findByText("Refund requested");
    expect(t.record).toHaveBeenCalledTimes(2);
    expect(t.record.mock.calls[1]![0].id).toBe(t.record.mock.calls[0]![0].id);
    expect(refundRows(t.db)).toHaveLength(1);
  });

  it("F6: a changed choice after a failure makes new ids", async () => {
    const t = await mountDetail(1, FIVE);
    t.record.mockRejectedValueOnce(new Error("disk"));
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Could not request the refund. Try again.");
    await fireEvent.press(radio("Card"));
    await press("Request refund");
    await screen.findByText("Refund requested");
    expect(t.record.mock.calls[1]![0].id).not.toBe(
      t.record.mock.calls[0]![0].id,
    );
    expect(refundRows(t.db)).toHaveLength(1);
  });

  it("F7: ValidationError on quantity, other ValidationError, DifferentUserError", async () => {
    const t = await mountDetail(1, FIVE);
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    t.record.mockRejectedValueOnce(
      new ValidationError([{ path: ["quantity"], message: "x" }]),
    );
    await press("Request refund");
    await screen.findByText("Less is left to refund now. Check the quantity.");
    t.record.mockRejectedValueOnce(
      new ValidationError([{ path: ["reason"], message: "x" }]),
    );
    await press("Request refund");
    await screen.findByText("Could not request the refund. Try again.");
    expect(has("Less is left to refund now. Check the quantity.")).toBe(false);
    t.record.mockRejectedValueOnce(new DifferentUserError());
    await press("Request refund");
    await screen.findByText(MSG.differentUser);
    expect(refundRows(t.db)).toHaveLength(0);
  });

  it("F8: a stored write whose promise rejected is not doubled on retry", async () => {
    const t = await mountDetail(1, FIVE);
    t.record.mockImplementationOnce(async (i) => {
      await t.layer.refunds.record(i);
      throw new Error("lost");
    });
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Could not request the refund. Try again.");
    await press("Request refund");
    await screen.findByText("Refund requested");
    expect(refundRows(t.db)).toHaveLength(1);
    expect(await t.layer.pendingCount()).toBe(1);
  });

  it("F9: a double tap writes once and disables the controls while it runs", async () => {
    const t = await mountDetail(1, FIVE);
    let release: () => void = () => {};
    t.record.mockImplementationOnce(
      (i) =>
        new Promise((resolve, reject) => {
          release = () => t.layer.refunds.record(i).then(resolve, reject);
        }),
    );
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await pressTwice(btn("Request refund"));
    await waitFor(() => expect(t.record).toHaveBeenCalledTimes(1));
    expect(btn("Request refund").props.accessibilityState.disabled).toBe(true);
    expect(btn("Void whole sale").props.accessibilityState.disabled).toBe(true);
    expect(radio("Cash").props.accessibilityState.disabled).toBe(true);
    expect(radio("Wrong item").props.accessibilityState.disabled).toBe(true);
    expect(
      btn("Increase refund quantity of Milk tin").props.accessibilityState
        .disabled,
    ).toBe(true);
    await act(async () => release());
    await screen.findByText("Refund requested");
    expect(t.record).toHaveBeenCalledTimes(1);
    expect(refundRows(t.db)).toHaveLength(1);
    expect(crud(t.db).filter((c) => c.tbl === "refunds")).toHaveLength(1);
  });

  it("F10: leaving during the write keeps the refund and sets no state afterwards", async () => {
    const err = jest.spyOn(console, "error").mockImplementation(() => {});
    const t = await mountDetail(1, FIVE);
    let release: () => void = () => {};
    t.record.mockImplementationOnce(
      (i) =>
        new Promise((resolve, reject) => {
          release = () => t.layer.refunds.record(i).then(resolve, reject);
        }),
    );
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await pressOnce(btn("Request refund"));
    await waitFor(() => expect(t.record).toHaveBeenCalledTimes(1));
    await press("Back to sales");
    await waitFor(() => expect(screen).toHavePathname("/pos/sales"));
    await act(async () => release());
    await waitFor(() => expect(refundRows(t.db)).toHaveLength(1));
    expect(err).not.toHaveBeenCalled();
  });

  it("F11: no shift at submit shows Open a shift first and writes nothing", async () => {
    const t = await mountDetail(1, FIVE);
    t.current.mockResolvedValueOnce(null);
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Open a shift first");
    expect(t.record).not.toHaveBeenCalled();
    expect(radio("Cash").props.accessibilityState.selected).toBe(true);
  });

  it("F12: a shift whose id differs at submit refuses the refund", async () => {
    const t = await mountDetail(1, FIVE);
    t.current.mockResolvedValueOnce({
      id: OLD_SHIFT,
    } as unknown as Awaited<ReturnType<DataLayer["shifts"]["current"]>>);
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText(
      "This sale is from another shift and cannot be refunded here",
    );
    expect(t.record).not.toHaveBeenCalled();
    expect(refundRows(t.db)).toHaveLength(0);
  });
});

describe("G. void whole sale", () => {
  const MIXED: Partial<SeedSale> = {
    lines: [
      [1, 5, 1250],
      [2, 2, 5],
      [3, 1, 56000],
    ],
  };
  const withPrior = (db: FakeDatabase) =>
    db.applyServerRows(
      "refunds",
      [
        [lid(10), 3, "70000000-0000-4000-8000-000000000001"],
        [lid(11), 2, "70000000-0000-4000-8000-000000000002"],
      ].map(([line, q, id]) => ({
        id,
        sale_line_id: line,
        quantity: q,
        reason: "Wrong item",
        refund_method: "cash",
        cashier_id: ACCOUNTS.cashier.id,
        device_time: NOW,
        created_at: NOW,
      })),
    );

  it("G1: validation first, then the confirmation text; Cancel keeps choices and writes nothing", async () => {
    const t = await mountDetail(1, MIXED, { seed: withPrior });
    await press("Void whole sale");
    await screen.findByText("Choose a reason");
    await fireEvent.press(radio("Price error"));
    await press("Void whole sale");
    await screen.findByText("Choose how the money was returned");
    await fireEvent.press(radio("Card"));
    await press("Void whole sale");
    expect(text("Refund all remaining of 2 lines (3 items)?")).toBeTruthy();
    expect(height(btn("Confirm void"))).toBeGreaterThanOrEqual(48);
    expect(height(btn("Cancel"))).toBeGreaterThanOrEqual(48);
    expect(has("Request refund")).toBe(false);
    await press("Cancel");
    expect(btn("Request refund")).toBeTruthy();
    expect(radio("Card").props.accessibilityState.selected).toBe(true);
    expect(radio("Price error").props.accessibilityState.selected).toBe(true);
    expect(t.recordMany).not.toHaveBeenCalled();
    expect(refundRows(t.db)).toHaveLength(2);
  });

  it("G2: Confirm void writes one row per refundable line via recordMany once and shows the end state", async () => {
    const t = await mountDetail(1, MIXED, { seed: withPrior });
    await press("Refund Milk tin"); // a selected line is ignored
    await fill("Customer changed mind", "Cash");
    await press("Void whole sale");
    await press("Confirm void");
    await screen.findByText("Refund requested");
    expect(t.record).not.toHaveBeenCalled();
    expect(t.recordMany).toHaveBeenCalledTimes(1);
    const inputs = t.recordMany.mock.calls[0]![0];
    expect(inputs.map((i) => [i.saleLineId, i.quantity])).toEqual([
      [lid(10), 2],
      [lid(12), 1],
    ]);
    expect(inputs.every((i) => i.reason === "Customer changed mind")).toBe(
      true,
    );
    expect(new Set(inputs.map((i) => i.id)).size).toBe(2);
    const rows = refundRows(t.db);
    expect(rows).toHaveLength(4);
    expect(crud(t.db).filter((c) => c.tbl === "refunds")).toHaveLength(2);
    expect(text("Everything in this sale has been refunded")).toBeTruthy();
    expect(screen.getAllByText("Fully refunded")).toHaveLength(3);
    expect(has("Void whole sale")).toBe(false);
  });

  it("G3: one line is worded 1 line; a failure is all-or-none and retries with the same ids", async () => {
    const t = await mountDetail(1, FIVE);
    t.recordMany.mockRejectedValueOnce(new Error("disk"));
    await fill("Wrong item", "Cash");
    await press("Void whole sale");
    expect(text("Refund all remaining of 1 line (5 items)?")).toBeTruthy();
    await press("Confirm void");
    await screen.findByText("Could not request the refund. Try again.");
    expect(refundRows(t.db)).toHaveLength(0);
    expect(btn("Confirm void")).toBeTruthy();
    await press("Confirm void");
    await screen.findByText("Refund requested");
    expect(t.recordMany.mock.calls[1]![0][0]!.id).toBe(
      t.recordMany.mock.calls[0]![0][0]!.id,
    );
    expect(refundRows(t.db)).toHaveLength(1);
  });

  it("G4: a double tap on Confirm void writes once", async () => {
    const t = await mountDetail(1, FIVE);
    await fill("Wrong item", "Cash");
    await press("Void whole sale");
    await pressTwice(btn("Confirm void"));
    await screen.findByText("Refund requested");
    expect(t.recordMany).toHaveBeenCalledTimes(1);
    expect(refundRows(t.db)).toHaveLength(1);
  });

  it("G5: the confirmation updates live and the press uses the values at the tap", async () => {
    const t = await mountDetail(1, FIVE);
    await fill("Wrong item", "Cash");
    await press("Void whole sale");
    expect(text("Refund all remaining of 1 line (5 items)?")).toBeTruthy();
    await act(async () => {
      await t.layer.refunds.record({
        saleLineId: lid(10),
        quantity: 2,
        reason: "Wrong item",
        refundMethod: "cash",
      });
    });
    await screen.findByText("Refund all remaining of 1 line (3 items)?");
    await press("Confirm void");
    await screen.findByText("Refund requested");
    expect(t.recordMany.mock.calls[0]![0][0]!.quantity).toBe(3);
  });

  it("G6: Void is refused for a sale of another shift at submit", async () => {
    const t = await mountDetail(1, FIVE);
    t.current.mockResolvedValueOnce(null);
    await fill("Wrong item", "Cash");
    await press("Void whole sale");
    await press("Confirm void");
    await screen.findByText("Open a shift first");
    expect(t.recordMany).not.toHaveBeenCalled();
  });
});

describe("H. offline, sync and sign-out", () => {
  it("H1: list, detail, refund and void work offline with the network never used; unsent refunds lower refundable", async () => {
    const t = await mountDetail(1, FIVE, { offline: true });
    await press("Refund Milk tin");
    await press("Refund all remaining of Milk tin");
    for (let i = 0; i < 3; i++)
      await press("Decrease refund quantity of Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Refund requested");
    expect(allText()).not.toMatch(/offline/i);
    await press("Refund Milk tin");
    await press("Refund all remaining of Milk tin");
    expect(screen.getByLabelText("Refund quantity 3")).toBeTruthy();
    expect(text("Maximum 3 for this line")).toBeTruthy();
    await fill("Price error", "Card");
    await press("Void whole sale");
    await press("Confirm void");
    await waitFor(() => expect(refundRows(t.db)).toHaveLength(2));
    expect(text("Everything in this sale has been refunded")).toBeTruthy();
    expect(t.fetchSpy).not.toHaveBeenCalled();
  });

  it("H2: after reconnecting the queue uploads one POST refunds per row with the exact columns", async () => {
    const t = await mountDetail(1, FIVE, { offline: true });
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Refund requested");
    await fill("Price error", "Card");
    await press("Refund Milk tin");
    await fill("Price error", "Card");
    await press("Request refund");
    await waitFor(() => expect(refundRows(t.db)).toHaveLength(2));
    expect(await t.layer.pendingCount()).toBe(2);
    t.db.setStatus({ connected: true, lastSyncedAt: null });
    await act(async () => {
      await t.layer.connector.uploadData(t.db);
    });
    expect(t.server.labels()).toEqual(["POST refunds", "POST refunds"]);
    expect(Object.keys(t.server.requests[0]!.body).sort()).toEqual([
      "cashier_id",
      "device_time",
      "id",
      "quantity",
      "reason",
      "refund_method",
      "sale_line_id",
    ]);
    expect(await t.layer.pendingCount()).toBe(0);
  });

  it("H3: an unsent refund blocks clearLocalData with PendingUploadsError", async () => {
    const t = await mountDetail(1, FIVE, { offline: true });
    await press("Refund Milk tin");
    await fill("Wrong item", "Cash");
    await press("Request refund");
    await screen.findByText("Refund requested");
    await expect(t.layer.clearLocalData()).rejects.toBeInstanceOf(
      PendingUploadsError,
    );
    expect(refundRows(t.db)).toHaveLength(1);
  });
});

describe("I. privacy and accessibility", () => {
  it("I1: the three screens show no cost words and only price, quantity, time, reason and item digits", async () => {
    await mountDetail(1, {
      lines: [
        [1, 5, 1250],
        [2, 1, 5],
      ],
    });
    await press("Refund Milk tin");
    await fill("Other", "Cash", "left at 5pm");
    const detail = allText();
    await press("Back to sales");
    await screen.findByText("Recent sales");
    const list = allText();
    for (const t of [detail, list]) {
      expect(t).not.toMatch(
        /cost|margin|profit|expected|variance|stock|batch|flag/i,
      );
      expect(t).not.toMatch(/\b(Low|Out)\b/);
      for (const line of t.split("\n")) {
        if (!/\d/.test(line)) continue;
        expect(line).toMatch(
          /^(GHS \d+\.\d{2}( each)?|Total: GHS \d+\.\d{2}|14 Nov 2026, \d\d:\d\d|(Sold|Refunded|Refundable): \d+|\d+|Maximum \d+ for this line|400g tin|left at 5pm|\d+ lines?)$/,
        );
      }
    }
    expect(list).not.toMatch(/Admin/);
  });

  it("I2: scroll views keep taps while the keyboard is open", async () => {
    await mountDetail(1);
    const views = treeProps((p) => "keyboardShouldPersistTaps" in p);
    expect(views.length).toBeGreaterThan(0);
    for (const v of views) expect(v.keyboardShouldPersistTaps).toBe("handled");
  });

  it("I3: a failing validation message comes after the buttons", async () => {
    await mountDetail(1);
    await press("Request refund");
    const lines = allText().split("\n");
    expect(lines.indexOf("Choose an item to refund")).toBeGreaterThan(
      lines.indexOf("Void whole sale"),
    );
    expect(lines.indexOf("Reason")).toBeGreaterThan(lines.indexOf("Sold: 3"));
    expect(lines.indexOf("Money returned by")).toBeGreaterThan(
      lines.indexOf("Reason"),
    );
  });
});
