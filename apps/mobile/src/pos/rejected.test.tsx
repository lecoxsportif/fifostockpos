import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { ACCOUNTS, makeEnv, seedStore } from "../auth/testing/harness";
import type { DataLayerPort } from "../auth/types";
import { createDataLayer } from "../db/data-layer";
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

const OPENED = "2026-11-14T10:00:00.000Z";
const pad = (n: number) => String(n).padStart(12, "0");
const iid = (n: number) => `20000000-0000-4000-8000-${pad(n)}`;
const sid = (n: number) => `50000000-0000-4000-8000-${pad(n)}`;
const lid = (n: number) => `60000000-0000-4000-8000-${pad(n)}`;
const SHIFT_ID = "30000000-0000-4000-8000-000000000001";

const NOT_ACCEPTED = "This sale was not accepted by the server. Ask an Admin.";
const PART = "Only part of this sale was accepted by the server. Ask an Admin.";
const NO_REFUND = "Refunds are not possible for this sale.";
const CLOCK =
  "The date or time on this phone is earlier than when this shift was opened. Fix the date and time in Settings, then try again.";

afterEach(() => {
  setAuthServiceForTests(null);
  jest.restoreAllMocks();
});

function seedSale(db: FakeDatabase, n: number) {
  db.applyServerRows("sales", [
    {
      id: sid(n),
      cashier_id: ACCOUNTS.cashier.id,
      shift_id: SHIFT_ID,
      device_time: `2026-11-14T10:0${n}:00.000Z`,
      payment_method: "cash",
      payment_reference: null,
    },
  ]);
  db.applyServerRows("sale_lines", [
    {
      id: lid(n * 10),
      sale_id: sid(n),
      item_id: iid(1),
      quantity: 2,
      charged_unit_price: 1250,
    },
    {
      id: lid(n * 10 + 1),
      sale_id: sid(n),
      item_id: iid(1),
      quantity: 1,
      charged_unit_price: 1250,
    },
  ]);
}

let failedCount = 0;
async function fail(
  db: FakeDatabase,
  table: string,
  recordId: string,
  reason: string,
  payload: object = {},
) {
  await act(async () => {
    await db.execute(
      `INSERT INTO failed_uploads (id, table_name, record_id, op, payload, error_code, error_message, http_status, reason, failed_at)
       VALUES (?, ?, ?, 'PUT', ?, '23503', 'secret server text', 400, ?, '2026-11-14T10:30:00.000Z')`,
      [`f-${failedCount++}`, table, recordId, JSON.stringify(payload), reason],
    );
  });
}
const rejectSale = (db: FakeDatabase, n: number) =>
  fail(db, "sales", sid(n), "rejected");
const rejectLine = (db: FakeDatabase, n: number) =>
  fail(db, "sale_lines", lid(n * 10 + 1), "rejected", { sale_id: sid(n) });

async function mount(
  opts: {
    url?: string;
    clock?: () => string;
    bare?: boolean;
    seed?: (db: FakeDatabase) => void;
  } = {},
) {
  const db = new FakeDatabase();
  const server = new FakeServer();
  let n = 1000;
  const layer = createDataLayer({
    db,
    session: new FakeSession(ACCOUNTS.cashier.id),
    fetch: server.fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => `40000000-0000-4000-8000-${pad(n++)}`,
    now: opts.clock ?? (() => "2026-11-14T11:00:00.000Z"),
  });
  db.applyServerRows("items", [
    {
      id: iid(1),
      name: "Milk tin",
      barcode: null,
      unit: "400g tin",
      active: 1,
    },
  ]);
  db.applyServerRows("item_price_state", [
    { id: iid(1), current_price: 1250, stock_state: "ok" },
  ]);
  db.applyServerRows("shifts", [
    {
      id: SHIFT_ID,
      opened_at: OPENED,
      opening_float: 5000,
      closed_at: null,
      counted_cash: null,
      created_at: OPENED,
    },
  ]);
  opts.seed?.(db);
  const port = (opts.bare
    ? {
        ...layer,
        sales: {
          record: layer.sales.record,
          get: layer.sales.get,
          watchForShift: layer.sales.watchForShift,
          watchDetail: layer.sales.watchDetail,
        },
      }
    : layer) as unknown as DataLayerPort;
  const env = makeEnv({ dataLayer: port });
  seedStore(env.store, ACCOUNTS.cashier);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: opts.url ?? "/pos" });
  await waitFor(() => expect(screen.queryByText("Loading shift")).toBeNull());
  return { db, layer };
}

const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.press(btn(name));
const allText = () =>
  screen
    .queryAllByText(/./)
    .map((x) => [x.props.children].flat(5).join(""))
    .join("\n");

describe("sale rows and detail of a sale the server did not accept (#153)", () => {
  it("shows the right text on the list row and the detail, only on the affected sales", async () => {
    const { db } = await mount({
      url: "/pos/sales",
      seed: (d) => [1, 2, 3].forEach((n) => seedSale(d, n)),
    });
    await screen.findByText("Recent sales");
    await screen.findAllByLabelText(/^Sale at /);
    expect(screen.queryByText(NOT_ACCEPTED)).toBeNull();
    await rejectSale(db, 1);
    await fail(db, "sale_lines", lid(10), "skipped", { sale_id: sid(1) });
    await rejectLine(db, 2);
    await fail(db, "refunds", sid(3), "rejected", { sale_id: sid(3) });
    await fail(db, "sales", sid(3), "photo_failed");
    await screen.findByText(NOT_ACCEPTED);
    expect(screen.getAllByText(NOT_ACCEPTED)).toHaveLength(1);
    expect(screen.getAllByText(PART)).toHaveLength(1);
    expect(allText()).not.toMatch(/23503|secret server text|RPC|error code/);
  });

  it("the rejected sale's detail shows its text and no refund form", async () => {
    const { db } = await mount({
      url: `/pos/sales/${sid(1)}`,
      seed: (d) => seedSale(d, 1),
    });
    await screen.findByText("Request refund");
    await rejectSale(db, 1);
    expect(await screen.findByText(NOT_ACCEPTED)).toBeTruthy();
    expect(screen.getByText(NO_REFUND)).toBeTruthy();
    expect(screen.queryByText("Request refund")).toBeNull();
    expect(screen.queryByText("Void whole sale")).toBeNull();
    expect(screen.queryByText("All remaining")).toBeNull();
    expect(screen.queryByLabelText(/^Refund Milk tin/)).toBeNull();
  });

  it("a part accepted sale shows its text and no refund form", async () => {
    const { db } = await mount({
      url: `/pos/sales/${sid(2)}`,
      seed: (d) => seedSale(d, 2),
    });
    await screen.findByText("Request refund");
    await rejectLine(db, 2);
    expect(await screen.findByText(PART)).toBeTruthy();
    expect(screen.getByText(NO_REFUND)).toBeTruthy();
    expect(screen.queryByText("Request refund")).toBeNull();
  });

  it("an accepted sale keeps its refund form and no message", async () => {
    await mount({ url: `/pos/sales/${sid(3)}`, seed: (d) => seedSale(d, 3) });
    expect(await screen.findByText("Request refund")).toBeTruthy();
    expect(screen.queryByText(NO_REFUND)).toBeNull();
  });

  it("without the watches the screens render as today", async () => {
    await mount({
      url: "/pos/sales",
      bare: true,
      seed: (d) => seedSale(d, 1),
    });
    expect(await screen.findByLabelText(/^Sale at /)).toBeTruthy();
    expect(screen.queryByText(NOT_ACCEPTED)).toBeNull();
  });
});

describe("count notice (#153)", () => {
  it("shows the real count on /pos, nothing at zero, and no money", async () => {
    const { db } = await mount({
      seed: (d) => [1, 2, 3].forEach((n) => seedSale(d, n)),
    });
    await screen.findByText("Shift open");
    expect(screen.queryByText(/not accepted by the server/)).toBeNull();
    await rejectSale(db, 1);
    expect(
      await screen.findByText(
        "1 sale was not accepted by the server. Ask an Admin.",
      ),
    ).toBeTruthy();
    await rejectLine(db, 2);
    expect(
      await screen.findByText(
        "2 sales were not accepted by the server. Ask an Admin.",
      ),
    ).toBeTruthy();
    expect(btn("Recent sales")).toBeTruthy();
    const notice = screen.getByText(/2 sales were/);
    expect(String(notice.props.children)).not.toMatch(/\d+\.\d\d|GHS/);
  });

  it("shows on the close screen, again after closing, and closing still works", async () => {
    const { db } = await mount({
      url: "/pos/close-shift",
      seed: (d) => seedSale(d, 1),
    });
    await rejectSale(db, 1);
    const note = "1 sale was not accepted by the server. Ask an Admin.";
    await screen.findByText(note);
    await fireEvent.changeText(
      screen.getByLabelText("Cash counted (GHS)"),
      "10",
    );
    await press("Continue");
    expect(await screen.findByText(note)).toBeTruthy();
    await fireEvent.press(
      await screen.findByRole("button", { name: "Confirm and close shift" }),
    );
    await screen.findByText("Shift closed");
    expect(await screen.findByText(note)).toBeTruthy();
    expect(allText()).not.toMatch(/expected|variance/i);
  });
});

describe("clock check on Complete Sale (#153)", () => {
  async function toCart(clock: () => string) {
    const ctx = await mount({ clock });
    await screen.findByText("Shift open");
    await fireEvent.press(await screen.findByLabelText(/^Milk tin,/));
    await press("View cart");
    await screen.findByText("Cart");
    await fireEvent.press(screen.getByRole("radio", { name: "Cash" }));
    return ctx;
  }

  it("earlier than openedAt: no sale, cart and choice kept, message shown", async () => {
    const { db } = await toCart(() => "2026-11-14T09:59:59.999Z");
    await press("Complete Sale");
    expect(await screen.findByText(CLOCK)).toBeTruthy();
    expect(db.rows("sales")).toHaveLength(0);
    expect(db.rows("ps_crud")).toHaveLength(0);
    expect(screen.getByLabelText(/^Milk tin, .*quantity 1/)).toBeTruthy();
    expect(screen.getByText("Paying by: Cash")).toBeTruthy();
  });

  it("equal to openedAt completes", async () => {
    const { db } = await toCart(() => OPENED);
    await press("Complete Sale");
    await waitFor(() => expect(db.rows("sales")).toHaveLength(1));
    expect(screen.queryByText(CLOCK)).toBeNull();
  });

  it("later than openedAt completes", async () => {
    const { db } = await toCart(() => "2026-11-14T12:00:00.000Z");
    await press("Complete Sale");
    await waitFor(() => expect(db.rows("sales")).toHaveLength(1));
  });

  it("refused first, then fixed: exactly one sale", async () => {
    let now = "2026-11-14T09:00:00.000Z";
    const { db } = await toCart(() => now);
    await press("Complete Sale");
    await screen.findByText(CLOCK);
    expect(db.rows("sales")).toHaveLength(0);
    now = "2026-11-14T10:30:00.000Z";
    await press("Complete Sale");
    await waitFor(() => expect(db.rows("sales")).toHaveLength(1));
    expect(db.rows("sale_lines")).toHaveLength(1);
  });
});
