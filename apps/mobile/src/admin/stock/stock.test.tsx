import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState } from "react-native";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
} from "../../auth/testing/harness";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";
import { depletedBatchesPath, itemPath, liveBatchesPath } from "./paths";

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../components/BarcodeScanner/testing/camera-mock")
      .expoCameraMock,
);

// ---- fake batches server ---------------------------------------------------

const ITEM = "5eed1000-0000-4000-8000-000000000001";
const ADMIN_ID = "1a2b3c4d-0000-4000-8000-000000000001";
const bid = (letter: string) => `${letter}0000000-0000-4000-8000-000000000000`;

interface AdjRow {
  id: string;
  quantity_change: number;
  category: string;
  reason: string;
  adjusted_by: string;
  created_at: string;
}

interface BatchRow {
  id: string;
  cost_price: number;
  selling_price: number;
  quantity_purchased: number;
  quantity_remaining: number;
  status: "queued" | "active" | "depleted";
  approved_at: string | null;
  stock_adjustments: AdjRow[];
}

const batch = (letter: string, o: Partial<BatchRow> = {}): BatchRow => ({
  id: bid(letter),
  cost_price: 400,
  selling_price: 500,
  quantity_purchased: 10,
  quantity_remaining: 10,
  status: "queued",
  approved_at: "2026-11-03T10:00:00+00:00",
  stock_adjustments: [],
  ...o,
});

/** The fixture of the issue: A depleted, B active (4 left), C queued, U never approved, D depleted. */
const fixture = (): BatchRow[] => [
  batch("a", {
    quantity_remaining: 0,
    status: "depleted",
    approved_at: "2026-11-01T10:00:00+00:00",
  }),
  batch("b", {
    quantity_remaining: 4,
    status: "active",
    approved_at: "2026-11-02T10:00:00+00:00",
  }),
  batch("c", { approved_at: "2026-11-03T10:00:00+00:00" }),
  batch("u", { approved_at: null }),
  batch("d", {
    quantity_remaining: 0,
    status: "depleted",
    approved_at: "2026-11-04T10:00:00+00:00",
  }),
];

interface Server {
  item: { id: string; name: string; unit: string; active: boolean } | null;
  batches: BatchRow[];
  /** Errors for the next requests of a kind, in order. */
  errors: Partial<Record<"item" | "live" | "depleted" | "post", unknown[]>>;
  /** Raw answer for the next request of a kind. */
  raw: Partial<Record<"item" | "live" | "depleted", unknown>>;
  /** Adjustments already applied, by id (a re-send changes nothing). */
  applied: Map<string, string>;
  /** Waits before answering a POST. */
  hold: Promise<void> | null;
  /** The POST is applied, then the answer is lost. */
  loseAnswer: boolean;
  /** Counts applied adjustments, for their times. */
  clock: number;
}

const response = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): AdminResponse => ({
  status,
  headers: {
    get: (n) =>
      Object.entries(headers).find(
        ([k]) => k.toLowerCase() === n.toLowerCase(),
      )?.[1] ?? null,
  },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

const code = (c: string, kind: "server" | "forbidden" = "server") =>
  new AdminApiError(kind, undefined, { status: 409, code: c });
const offline = () => new AdminApiError("offline");
const timeout = () => new AdminApiError("timeout");

const byFifo = (a: BatchRow, b: BatchRow) => {
  if (a.approved_at === b.approved_at) return a.id < b.id ? -1 : 1;
  if (a.approved_at === null) return 1;
  if (b.approved_at === null) return -1;
  return a.approved_at < b.approved_at ? -1 : 1;
};

const withHistory = (b: BatchRow): BatchRow => ({
  ...b,
  stock_adjustments: [...b.stock_adjustments].sort((x, y) =>
    x.created_at === y.created_at
      ? y.id < x.id
        ? -1
        : 1
      : y.created_at < x.created_at
        ? -1
        : 1,
  ),
});

/** The rule of #14, as the database applies it after an adjustment. */
function resetActive(batches: BatchRow[]) {
  const target = batches
    .filter((b) => b.approved_at !== null && b.quantity_remaining > 0)
    .sort(byFifo)[0];
  if (!target || target.status === "active") return;
  for (const b of batches) if (b.status === "active") b.status = "queued";
  target.status = "active";
}

function serve(api: FakeAdminApi): Server {
  const server: Server = {
    item: { id: ITEM, name: "Rice 50kg", unit: "bag", active: true },
    batches: fixture(),
    errors: {},
    raw: {},
    applied: new Map(),
    hold: null,
    loseAnswer: false,
    clock: 0,
  };
  api.request.mockImplementation(
    async (
      method: string,
      path: string,
      opts: { headers?: Record<string, string>; body?: unknown } = {},
    ) => {
      api.requests.push({
        method,
        path,
        headers: opts.headers ?? {},
        body: opts.body,
      });
      if (api.hold) await api.hold;
      let kind: "item" | "live" | "depleted" | "post" | "edit";
      if (method === "POST" && path === "rpc/adjust_stock") kind = "post";
      else if (path.startsWith("items?select=id,name,unit,active&"))
        kind = "item";
      else if (path.startsWith("items?select=id,name,barcode,")) kind = "edit";
      else if (path.includes("&status=neq.depleted&")) kind = "live";
      else if (path.includes("&status=eq.depleted&")) kind = "depleted";
      else throw new Error(`unexpected request ${method} ${path}`);
      if (kind !== "edit") {
        if (kind === "post" && server.hold) await server.hold;
        const err = server.errors[kind]?.shift();
        if (err) throw err;
      }
      if (
        kind !== "edit" &&
        kind !== "post" &&
        server.raw[kind] !== undefined
      ) {
        const raw = server.raw[kind];
        delete server.raw[kind];
        return response(200, raw as never, { "Content-Range": "0-0/1" });
      }
      const params = new URLSearchParams(path.split("?")[1]);
      switch (kind) {
        case "edit":
          return response(200, [
            {
              id: ITEM,
              name: "Rice 50kg",
              barcode: null,
              unit: "bag",
              reorder_threshold: 0,
              target_stock: 0,
              active: true,
            },
          ]);
        case "item":
          return response(200, server.item ? [server.item] : []);
        case "live":
          return response(
            200,
            server.batches
              .filter((b) => b.status !== "depleted")
              .sort(byFifo)
              .slice(0, Number(params.get("limit")))
              .map(withHistory),
          );
        case "depleted": {
          const all = server.batches
            .filter((b) => b.status === "depleted")
            .sort((a, b) => -byFifo(a, b));
          const offset = Number(params.get("offset"));
          const limit = Number(params.get("limit"));
          if (offset > 0 && offset >= all.length)
            throw code("PGRST103", "server");
          const page = all.slice(offset, offset + limit);
          const range =
            page.length === 0
              ? `*/${all.length}`
              : `${offset}-${offset + page.length - 1}/${all.length}`;
          return response(
            page.length < all.length ? 206 : 200,
            page.map(withHistory),
            {
              "Content-Range": range,
            },
          );
        }
        case "post": {
          const b = opts.body as {
            batch_id: string;
            quantity_change: number;
            category: string;
            reason: string;
            adjustment_id: string;
          };
          const row = server.batches.find((x) => x.id === b.batch_id);
          if (!row) throw code("P0002");
          if (!server.applied.has(b.adjustment_id)) {
            const next = row.quantity_remaining + b.quantity_change;
            if (next < 0 || next > row.quantity_purchased) throw code("23514");
            row.quantity_remaining = next;
            if (next === 0) row.status = "depleted";
            else if (row.status === "depleted") row.status = "queued";
            resetActive(server.batches);
            server.clock += 1;
            row.stock_adjustments.push({
              id: b.adjustment_id,
              quantity_change: b.quantity_change,
              category: b.category,
              reason: b.reason,
              adjusted_by: ADMIN_ID,
              created_at: `2026-11-16T14:05:0${server.clock}.000000+00:00`,
            });
            server.applied.set(b.adjustment_id, row.id);
          }
          if (server.loseAnswer) {
            server.loseAnswer = false;
            throw timeout();
          }
          return response(200, JSON.stringify(b.adjustment_id));
        }
      }
    },
  );
  return server;
}

// ---- harness ---------------------------------------------------------------

let api: FakeAdminApi;
let server: Server;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-16T14:05:09Z"));
  api = makeFakeAdminApi({ pending: 0, flags: 0 });
  server = serve(api);
  setAdminApiForTests(api);
  jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({
    remove: () => {},
  }));
});

afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const settle = () => advance(0);

async function mount(user: Account | null, url: string) {
  const env = makeEnv();
  if (user) {
    seedStore(env.store, user);
    env.client.profileOverride = user.profile;
  }
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: url });
  await settle();
  return env;
}
const mountStock = (id: string = ITEM) =>
  mount(ACCOUNTS.admin, `/admin/stock/${id}`);

const kindOf = (r: { method: string; path: string }) =>
  r.method === "POST"
    ? "post"
    : r.path.startsWith("items")
      ? "item"
      : r.path.includes("status=neq.depleted")
        ? "live"
        : "depleted";
const calls = (k: "item" | "live" | "depleted" | "post") =>
  api.requests.filter((r) => kindOf(r) === k);
const posts = () => calls("post");

const press = async (
  name: string,
  scope: Pick<typeof screen, "getByRole"> = screen,
) => {
  await fireEvent.press(scope.getByRole("button", { name }));
  await settle();
};
const type = async (label: string, text: string) => {
  await fireEvent.changeText(screen.getByLabelText(label), text);
  await settle();
};
const radio = async (name: string) => {
  await fireEvent.press(screen.getByRole("radio", { name }));
  await settle();
};
const isDisabled = (name: string) =>
  screen.getByRole("button", { name }).props.accessibilityState.disabled;
const card = (letter: string) => screen.getByTestId(`batch-${bid(letter)}`);
const textsOf = (el: Parameters<typeof within>[0]) =>
  within(el)
    .queryAllByText(/./)
    .map((t) => String(t.props.children));
const adjustLabel = (letter: string) =>
  `Adjust stock for batch ${bid(letter).slice(0, 8)}`;

async function open(letter: string) {
  await press(adjustLabel(letter));
}

async function fillForm(
  category: string,
  change: string,
  reason = "dropped in the store",
) {
  if (category) await radio(category);
  await type("Quantity change", change);
  await type("Reason", reason);
}

async function review(category: string, change: string, reason?: string) {
  await fillForm(category, change, reason);
  await press("Review change");
}

const hold = () => {
  let release!: () => void;
  const p = new Promise<void>((res) => (release = res));
  return {
    p,
    release: async () => {
      release();
      await settle();
    },
  };
};

// ---- A. route, frame and entry ---------------------------------------------

describe("A. route, frame and entry", () => {
  it("A1: the screen is titled Batches with Back, and the item line", async () => {
    await mountStock();
    expect(screen).toHavePathname(`/admin/stock/${ITEM}`);
    expect(screen.getByRole("header", { name: "Batches" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByText("Rice 50kg (bag)")).toBeTruthy();
    expect(screen.queryByText("Inactive")).toBeNull();
  });

  it("A1: an inactive item shows the word Inactive", async () => {
    server.item!.active = false;
    await mountStock();
    expect(screen.getByText("Inactive")).toBeTruthy();
  });

  it("A1: offline shows the message and no list or form; back online the same screen returns with the typed text", async () => {
    await mountStock();
    await open("b");
    await radio("Damaged");
    await type("Quantity change", "-2");
    await type("Reason", "dropped");
    server.errors.live = [offline()];
    await press("Refresh");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText("Batch b0000000")).toBeNull();
    expect(screen.queryByLabelText("Quantity change")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(screen).toHavePathname(`/admin/stock/${ITEM}`);
    expect(screen.getByRole("header", { name: "Batches" })).toBeTruthy();
    expect(screen.getByLabelText("Quantity change").props.value).toBe("-2");
    expect(screen.getByLabelText("Reason").props.value).toBe("dropped");
    expect(
      screen.getByRole("radio", { name: "Damaged" }).props.accessibilityState
        .selected,
    ).toBe(true);
  });

  it("A1: /admin/stock is the Stock home (task 42), not a batches screen", async () => {
    await mount(ACCOUNTS.admin, "/admin/stock");
    expect(screen.getByRole("header", { name: "Stock" })).toBeTruthy();
    expect(screen.queryByText("Refresh")).toBeNull();
    expect(api.request).not.toHaveBeenCalled();
  });

  it("A2: the Edit item screen has Stock and batches above Deactivate, which opens the screen and keeps the unsaved text", async () => {
    await mount(ACCOUNTS.admin, `/admin/items/${ITEM}`);
    const labels = screen
      .getAllByRole("button")
      .map((b) => b.props.accessibilityLabel);
    expect(labels.indexOf("Stock and batches")).toBeGreaterThan(-1);
    expect(labels.indexOf("Stock and batches")).toBeLessThan(
      labels.indexOf("Deactivate"),
    );
    expect(isDisabled("Stock and batches")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Name"), "Rice big");
    await press("Stock and batches");
    expect(screen).toHavePathname(`/admin/stock/${ITEM}`);
    expect(screen.getByRole("header", { name: "Batches" })).toBeTruthy();
    await press("Back");
    expect(screen).toHavePathname(`/admin/items/${ITEM}`);
    expect(screen.getByLabelText("Name").props.value).toBe("Rice big");
  });

  it("A2: the create screen has no Stock and batches button", async () => {
    await mount(ACCOUNTS.admin, "/admin/items/new");
    expect(
      screen.queryByRole("button", { name: "Stock and batches" }),
    ).toBeNull();
  });

  it("A3: an id that is not a UUID shows Item not found and Back, with no request", async () => {
    await mountStock("not-a-uuid");
    expect(screen.getByText("Item not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Batches" })).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
  });

  const inactiveAdmin: Account = {
    ...ACCOUNTS.admin,
    profile: { role: "admin", active: false },
  };
  it.each([
    ["signed out", null, "/sign-in"],
    ["cashier", ACCOUNTS.cashier, "/pos"],
    ["buyer", ACCOUNTS.buyer, "/intake"],
    ["inactive", ACCOUNTS.inactive, "/no-access"],
    ["inactive admin", inactiveAdmin, "/no-access"],
  ] as Array<[string, Account | null, string]>)(
    "A3: %s opening the screen ends on %s and the fake API sees no request",
    async (_n, user, home) => {
      await mount(user, `/admin/stock/${ITEM}`);
      await advance(60_000);
      expect(screen).toHavePathname(home);
      expect(api.request).not.toHaveBeenCalled();
      expect(api.count).not.toHaveBeenCalled();
    },
  );
});

// ---- B. what is requested ---------------------------------------------------

describe("B. what is requested", () => {
  it("B1: on open the three requests are exact; only the depleted one counts", async () => {
    await mountStock();
    expect(api.requests).toHaveLength(3);
    const get = (k: "item" | "live" | "depleted") => calls(k)[0]!;
    expect(get("item").method).toBe("GET");
    expect(get("item").path).toBe(itemPath(ITEM));
    expect(get("live").path).toBe(liveBatchesPath(ITEM));
    expect(get("live").headers).toEqual({});
    expect(get("depleted").path).toBe(depletedBatchesPath(ITEM, 0));
    expect(get("depleted").headers).toEqual({ Prefer: "count=exact" });
  });

  it("B1: no polling when the timers advance", async () => {
    await mountStock();
    await advance(5 * 60_000);
    expect(api.requests).toHaveLength(3);
  });

  it("B1: Refresh sends the three requests again and reads Refreshing... meanwhile", async () => {
    await mountStock();
    const h = hold();
    server.errors = {};
    api.hold = h.p;
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    });
    expect(screen.getByRole("button", { name: "Refreshing..." })).toBeTruthy();
    expect(isDisabled("Refreshing...")).toBe(true);
    api.hold = null;
    await h.release();
    await settle();
    expect(api.requests).toHaveLength(6);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("B1: the connection coming back from offline loads again", async () => {
    await mountStock();
    server.errors.live = [offline()];
    await press("Refresh");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    const before = api.requests.length;
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(api.requests.length).toBe(before + 3);
  });

  it("B1: a new load comes when the screen gains focus again", async () => {
    await mount(ACCOUNTS.admin, `/admin/items/${ITEM}`);
    await press("Stock and batches");
    expect(api.requests.filter((r) => r.path.includes("status="))).toHaveLength(
      2,
    );
    await press("Back");
    await press("Stock and batches");
    expect(api.requests.filter((r) => r.path.includes("status="))).toHaveLength(
      4,
    );
  });

  it("B1: [] for the item is Item not found with Back", async () => {
    server.item = null;
    await mountStock();
    expect(screen.getByText("Item not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("B3: Load more asks for the offset of the rows loaded and appends without duplicates", async () => {
    server.batches = [
      ...fixture().filter((b) => b.status !== "depleted"),
      ...Array.from({ length: 45 }, (_, i) =>
        batch(`d${String(i).padStart(2, "0")}`.slice(0, 3), {
          id: `d${String(i).padStart(2, "0")}00000-0000-4000-8000-000000000000`,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: `2026-10-${String(i + 1).padStart(2, "0")}T10:00:00+00:00`,
        }),
      ),
    ];
    await mountStock();
    expect(screen.getByText("Depleted batches")).toBeTruthy();
    expect(screen.getByText("Showing 20 of 45")).toBeTruthy();
    expect(screen.getAllByText("Status: Depleted")).toHaveLength(20);
    await press("Load more");
    const second = calls("depleted")[1]!;
    expect(second.path).toBe(depletedBatchesPath(ITEM, 20));
    expect(second.headers).toEqual({ Prefer: "count=exact" });
    expect(screen.getByText("Showing 40 of 45")).toBeTruthy();
    await press("Load more");
    expect(calls("depleted")[2]!.path).toBe(depletedBatchesPath(ITEM, 40));
    expect(screen.getByText("45 depleted batches")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    const labels = screen
      .getAllByText(/^Batch [0-9a-z]{8}$/)
      .map((t) => String(t.props.children));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("B3: a row that moved onto the next page is shown once", async () => {
    server.batches = [
      ...fixture().filter((b) => b.status !== "depleted"),
      ...Array.from({ length: 25 }, (_, i) =>
        batch("e", {
          id: `e${String(i).padStart(2, "0")}00000-0000-4000-8000-000000000000`,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00+00:00`,
        }),
      ),
    ];
    await mountStock();
    // Another batch is approved and depleted meanwhile: page two repeats the last row of page one.
    server.batches.push(
      batch("f", {
        quantity_remaining: 0,
        status: "depleted",
        approved_at: "2026-10-30T10:00:00+00:00",
      }),
    );
    await press("Load more");
    const labels = screen
      .getAllByText(/^Batch [0-9a-z]{8}$/)
      .map((t) => String(t.props.children));
    expect(new Set(labels).size).toBe(labels.length);
    expect(screen.getByText("Showing 25 of 26")).toBeTruthy();
  });

  it("B3: while loading Load more reads Loading... and is disabled; a second press sends one request", async () => {
    server.batches = [
      ...fixture(),
      ...Array.from({ length: 25 }, (_, i) =>
        batch("e", {
          id: `e${String(i).padStart(2, "0")}00000-0000-4000-8000-000000000000`,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00+00:00`,
        }),
      ),
    ];
    await mountStock();
    const before = calls("depleted").length;
    const h = hold();
    api.hold = h.p;
    const button = screen.getByRole("button", { name: "Load more" });
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    expect(calls("depleted")).toHaveLength(before + 1);
    expect(screen.getByRole("button", { name: "Loading..." })).toBeTruthy();
    expect(isDisabled("Loading...")).toBe(true);
    api.hold = null;
    await h.release();
    await settle();
    expect(calls("depleted")).toHaveLength(before + 1);
  });

  it("B3: a failed Load more keeps the rows, says so and keeps the button", async () => {
    server.batches = [
      ...fixture(),
      ...Array.from({ length: 25 }, (_, i) =>
        batch("e", {
          id: `e${String(i).padStart(2, "0")}00000-0000-4000-8000-000000000000`,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00+00:00`,
        }),
      ),
    ];
    await mountStock();
    server.errors.depleted = [code("XX000")];
    await press("Load more");
    expect(screen.getByText("Could not load more batches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    expect(screen.getAllByText("Status: Depleted")).toHaveLength(20);
  });

  it("B3: PGRST103 hides the button and reads page one again", async () => {
    server.batches = [
      ...fixture(),
      ...Array.from({ length: 25 }, (_, i) =>
        batch("e", {
          id: `e${String(i).padStart(2, "0")}00000-0000-4000-8000-000000000000`,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: `2026-09-${String(i + 1).padStart(2, "0")}T10:00:00+00:00`,
        }),
      ),
    ];
    await mountStock();
    // Other Admins removed almost every depleted batch meanwhile.
    server.batches = server.batches.slice(0, 6);
    await press("Load more");
    const last = calls("depleted").slice(-2);
    expect(last[0]!.path).toBe(depletedBatchesPath(ITEM, 20));
    expect(last[1]!.path).toBe(depletedBatchesPath(ITEM, 0));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText("Could not load more batches")).toBeNull();
  });

  it("B6: a malformed row is a failed load, with Try again", async () => {
    server.raw.live = [{ id: "x" }];
    await mountStock();
    expect(screen.getByText("Could not load the batches")).toBeTruthy();
    expect(screen.queryByText("Status: Active")).toBeNull();
    await press("Try again");
    expect(screen.getByText("Status: Active")).toBeTruthy();
    expect(screen.queryByText("Could not load the batches")).toBeNull();
  });

  it("B6: a batch with a malformed history entry is a failed load", async () => {
    server.raw.depleted = [
      batch("a", {
        status: "depleted",
        quantity_remaining: 0,
        stock_adjustments: [
          {
            id: "x",
            quantity_change: 0,
            category: "damaged",
            reason: "r",
            adjusted_by: "u",
            created_at: "2026-11-01T10:00:00+00:00",
          },
        ],
      }),
    ];
    await mountStock();
    expect(screen.getByText("Could not load the batches")).toBeTruthy();
  });
});

// ---- C. what is shown --------------------------------------------------------

describe("C. what is shown", () => {
  it("C2: the fixture shows B, C, U in FIFO order with the exact lines", async () => {
    await mountStock();
    expect(
      screen.getAllByText(/^Batch [0-9a-z]{8}$/).map((t) => t.props.children),
    ).toEqual([
      "Batch b0000000",
      "Batch c0000000",
      "Batch u0000000",
      "Batch d0000000",
      "Batch a0000000",
    ]);
    expect(textsOf(card("b")).slice(0, 7)).toEqual([
      "Batch b0000000",
      "Status: Active",
      "Approved 2 Nov 2026, 10:00",
      "Cost: GHS 4.00",
      "Selling price: GHS 5.00",
      "Purchased: 10",
      "Remaining: 4",
    ]);
    expect(textsOf(card("c"))).toContain("Status: Queued");
    expect(textsOf(card("u"))).toContain("Not approved yet");
    expect(textsOf(card("u"))).not.toContain("Approved 3 Nov 2026, 10:00");
    expect(screen.queryByRole("button", { name: adjustLabel("u") })).toBeNull();
    expect(screen.getByRole("button", { name: adjustLabel("b") })).toBeTruthy();
    expect(screen.getByRole("button", { name: adjustLabel("c") })).toBeTruthy();
  });

  it("C2: a cost of 0 reads GHS 0.00 and money is exact", async () => {
    server.batches = [
      batch("b", { cost_price: 0, selling_price: 105, status: "active" }),
    ];
    await mountStock();
    expect(screen.getByText("Cost: GHS 0.00")).toBeTruthy();
    expect(screen.getByText("Selling price: GHS 1.05")).toBeTruthy();
  });

  it("C3: depleted batches are in their own section, newest first, with the count line", async () => {
    await mountStock();
    expect(screen.getByText("Depleted batches")).toBeTruthy();
    expect(screen.getByText("2 depleted batches")).toBeTruthy();
    expect(textsOf(card("a"))).toContain("Status: Depleted");
    expect(textsOf(card("a"))).toContain("Remaining: 0");
    const order = screen
      .getAllByText(/^Batch [0-9a-z]{8}$/)
      .map((t) => String(t.props.children));
    expect(order.indexOf("Batch d0000000")).toBeLessThan(
      order.indexOf("Batch a0000000"),
    );
    expect(order.indexOf("Batch u0000000")).toBeLessThan(
      order.indexOf("Batch d0000000"),
    );
    expect(screen.getByRole("button", { name: adjustLabel("a") })).toBeTruthy();
  });

  it("C3: one depleted batch reads 1 depleted batch; none hides the section", async () => {
    server.batches = fixture().filter((b) => b.id !== bid("d"));
    await mountStock();
    expect(screen.getByText("1 depleted batch")).toBeTruthy();
  });

  it("C3: no depleted batch means no section", async () => {
    server.batches = fixture().filter((b) => b.status !== "depleted");
    await mountStock();
    expect(screen.queryByText("Depleted batches")).toBeNull();
  });

  it("C1: no live batch says No batches with stock; no batch at all says No batches yet", async () => {
    server.batches = fixture().filter((b) => b.status === "depleted");
    await mountStock();
    expect(screen.getByText("No batches with stock")).toBeTruthy();
    expect(screen.getByText("Depleted batches")).toBeTruthy();
  });

  it("C1: no batch at all", async () => {
    server.batches = [];
    await mountStock();
    expect(screen.getByText("No batches yet")).toBeTruthy();
    expect(screen.queryByText("No batches with stock")).toBeNull();
    expect(screen.queryByText("Depleted batches")).toBeNull();
  });

  it("C4: 200 live rows show Showing the first 200 batches; fewer do not", async () => {
    server.batches = Array.from({ length: 200 }, (_, i) =>
      batch("c", {
        id: `c${String(i).padStart(3, "0")}0000-0000-4000-8000-000000000000`,
        approved_at: `2026-10-01T10:00:${String(i % 60).padStart(2, "0")}+00:00`,
      }),
    );
    await mountStock();
    expect(screen.getByText("Showing the first 200 batches")).toBeTruthy();
  });

  it("C4: below the cap there is no cap line", async () => {
    await mountStock();
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it("C1: the first load failure shows the text and Try again; a Refresh failure keeps the list", async () => {
    server.errors.item = [code("XX000")];
    await mountStock();
    expect(screen.getByText("Could not load the batches")).toBeTruthy();
    expect(screen.queryByText("Refresh")).toBeNull();
    await press("Try again");
    expect(screen.getByText("Batch b0000000")).toBeTruthy();
    expect(screen.queryByText("Could not load the batches")).toBeNull();
    server.errors.live = [code("XX000")];
    await press("Refresh");
    expect(screen.getByText("Could not load the batches")).toBeTruthy();
    expect(screen.getByText("Batch b0000000")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("C1: Loading... shows while the first answer is pending", async () => {
    const h = hold();
    api.hold = h.p;
    await mountStock();
    expect(screen.getByText("Loading...")).toBeTruthy();
    api.hold = null;
    await h.release();
    await settle();
    expect(screen.queryByText("Loading...")).toBeNull();
  });

  it("C7: the history sits under each batch, newest first, in three lines", async () => {
    server.batches[1]!.stock_adjustments = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        quantity_change: 5,
        category: "found",
        reason: "found behind the shelf",
        adjusted_by: ADMIN_ID,
        created_at: "2026-11-15T09:00:00.000000+00:00",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        quantity_change: -2,
        category: "damaged",
        reason: "Dropped, box torn",
        adjusted_by: ADMIN_ID,
        created_at: "2026-11-16T14:05:00.123456+00:00",
      },
    ];
    await mountStock();
    const t = textsOf(card("b"));
    const from = t.indexOf("Adjustments");
    expect(t.slice(from)).toEqual([
      "Adjustments",
      "-2 Damaged",
      "Admin 1a2b3c4d, 16 Nov 2026, 14:05",
      "Reason: Dropped, box torn",
      "+5 Found",
      "Admin 1a2b3c4d, 15 Nov 2026, 09:00",
      "Reason: found behind the shelf",
    ]);
    expect(textsOf(card("c"))).toContain("No adjustments yet");
  });

  it("C6: Adjust stock buttons are labelled and at least 48 high", async () => {
    await mountStock();
    const b = screen.getByRole("button", { name: adjustLabel("b") });
    const flat = Object.assign(
      {},
      ...[b.props.style].flat(Infinity).filter(Boolean),
    ) as { minHeight?: number };
    expect(flat.minHeight).toBeGreaterThanOrEqual(48);
    expect(within(b).getByText("Adjust stock")).toBeTruthy();
  });
});

// ---- D. the form --------------------------------------------------------------

describe("D. the adjustment form", () => {
  it("D1: Adjust stock opens the form under that batch with nothing selected", async () => {
    await mountStock();
    await open("b");
    const form = within(screen.getByTestId(`adjust-form-${bid("b")}`));
    expect(form.getByText("Category")).toBeTruthy();
    for (const c of ["Damaged", "Missing", "Found", "Other"])
      expect(
        form.getByRole("radio", { name: c }).props.accessibilityState.selected,
      ).toBe(false);
    expect(form.getByText("Change (for example -2 or +5)")).toBeTruthy();
    const change = screen.getByLabelText("Quantity change");
    expect(change.props.keyboardType).toBe("numbers-and-punctuation");
    const reason = screen.getByLabelText("Reason");
    expect(reason.props.multiline).toBe(true);
    expect(reason.props.maxLength).toBe(500);
    expect(form.getByRole("button", { name: "Review change" })).toBeTruthy();
    expect(form.getByRole("button", { name: "Cancel" })).toBeTruthy();
    // under the batch card, above its history
    expect(
      within(card("b")).getByTestId(`adjust-form-${bid("b")}`),
    ).toBeTruthy();
    expect(within(card("c")).queryByLabelText("Reason")).toBeNull();
  });

  it("D1: choosing a category selects it and only it", async () => {
    await mountStock();
    await open("b");
    await radio("Found");
    expect(
      screen.getByRole("radio", { name: "Found" }).props.accessibilityState
        .selected,
    ).toBe(true);
    await radio("Other");
    expect(
      screen.getByRole("radio", { name: "Found" }).props.accessibilityState
        .selected,
    ).toBe(false);
  });

  it("D1: opening another form discards the first one's text; Cancel discards without a question", async () => {
    await mountStock();
    await open("b");
    await fillForm("Damaged", "-1", "x");
    await open("c");
    expect(screen.getAllByLabelText("Reason")).toHaveLength(1);
    expect(screen.getByLabelText("Reason").props.value).toBe("");
    expect(within(card("c")).getByLabelText("Reason")).toBeTruthy();
    await fillForm("Found", "+1", "y");
    await press("Cancel");
    expect(screen.queryByLabelText("Reason")).toBeNull();
    expect(posts()).toHaveLength(0);
    await open("c");
    expect(screen.getByLabelText("Reason").props.value).toBe("");
  });

  // Remaining 4, purchased 10 on B.
  const table: Array<[string, string, string, string, string]> = [
    [
      "Change empty",
      "Other",
      "  ",
      "Enter the change, for example -2 or +5",
      "r",
    ],
    ...["1.5", "1e3", "1,000", "--2", "+", "-", "- 2", "abc", "٢"].map(
      (c) =>
        [
          `Change ${JSON.stringify(c)}`,
          "Other",
          c,
          "The change must be a whole number like -2 or +5",
          "r",
        ] as [string, string, string, string, string],
    ),
    ...["0", "+0", "-0", "000"].map(
      (c) =>
        [`Change ${c}`, "Other", c, "The change cannot be 0", "r"] as [
          string,
          string,
          string,
          string,
          string,
        ],
    ),
    ["too large", "Other", "9007199254740992", "The change is too large", "r"],
    [
      "Found negative",
      "Found",
      "-3",
      "Found stock must be an increase: enter +3",
      "r",
    ],
    [
      "Damaged positive",
      "Damaged",
      "+3",
      "Damaged or missing stock must be a decrease: enter -3",
      "r",
    ],
    [
      "Missing unsigned",
      "Missing",
      "3",
      "Damaged or missing stock must be a decrease: enter -3",
      "r",
    ],
    [
      "below zero",
      "Other",
      "-5",
      "Cannot remove 5: only 4 left in this batch",
      "r",
    ],
    [
      "above purchased",
      "Other",
      "+7",
      "Cannot add 7: this batch can hold at most 6 more (purchased 10)",
      "r",
    ],
  ];

  it.each(table)(
    "D2: %s is blocked under the Change field and nothing is sent",
    async (_n, category, change, message, reason) => {
      await mountStock();
      await open("b");
      await fillForm(category, change, reason);
      await press("Review change");
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByText(/^Status after/)).toBeNull();
      expect(posts()).toHaveLength(0);
    },
  );

  it("D2: a batch that holds all it can refuses +1 with 0 more", async () => {
    await mountStock();
    await open("c");
    await fillForm("Other", "+1");
    await press("Review change");
    expect(
      screen.getByText(
        "Cannot add 1: this batch can hold at most 0 more (purchased 10)",
      ),
    ).toBeTruthy();
  });

  it.each(["", "   \n "])(
    "D2: a blank reason %j shows Enter a reason",
    async (reason) => {
      await mountStock();
      await open("b");
      await fillForm("Damaged", "-1", reason);
      await press("Review change");
      expect(screen.getByText("Enter a reason")).toBeTruthy();
      expect(posts()).toHaveLength(0);
    },
  );

  it("D2: every error shows at once, then they update while typing", async () => {
    await mountStock();
    await open("b");
    // Nothing is shown before the first press.
    expect(screen.queryByText("Choose a category")).toBeNull();
    await press("Review change");
    expect(screen.getByText("Choose a category")).toBeTruthy();
    expect(
      screen.getByText("Enter the change, for example -2 or +5"),
    ).toBeTruthy();
    expect(screen.getByText("Enter a reason")).toBeTruthy();
    await radio("Damaged");
    expect(screen.queryByText("Choose a category")).toBeNull();
    await type("Quantity change", "-9");
    expect(
      screen.getByText("Cannot remove 9: only 4 left in this batch"),
    ).toBeTruthy();
    await type("Quantity change", "-2");
    expect(screen.queryByText(/Cannot remove/)).toBeNull();
    await type("Reason", "dropped");
    expect(screen.queryByText("Enter a reason")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("D3: Review change shows the preview with the exact lines and the three buttons", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", " -2 ", "  dropped in the store  ");
    const form = within(screen.getByTestId(`adjust-form-${bid("b")}`));
    expect(
      textsOf(screen.getByTestId(`adjust-form-${bid("b")}`)).slice(0, 5),
    ).toEqual([
      "Batch b0000000: remaining changes from 4 to 2",
      "Category: Damaged",
      "Reason: dropped in the store",
      "Status after: Active",
      "Active batch after: b0000000",
    ]);
    for (const b of ["Confirm adjustment", "Edit", "Cancel"])
      expect(form.getByRole("button", { name: b })).toBeTruthy();
    expect(screen.queryByLabelText("Quantity change")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it.each([
    ["b", "Damaged", "-4", "Depleted", "c0000000"],
    ["a", "Found", "+3", "Active", "a0000000"],
    ["d", "Found", "+3", "Queued", "b0000000"],
    ["c", "Missing", "-1", "Queued", "b0000000"],
    ["c", "Missing", "-10", "Depleted", "b0000000"],
  ])(
    "D3: batch %s, %s %s gives Status after %s and Active batch after %s",
    async (letter, category, change, status, active) => {
      await mountStock();
      await open(letter);
      await review(category, change);
      expect(screen.getByText(`Status after: ${status}`)).toBeTruthy();
      expect(screen.getByText(`Active batch after: ${active}`)).toBeTruthy();
    },
  );

  it("D3: with no batch left the preview says Active batch after: none", async () => {
    server.batches = [batch("b", { quantity_remaining: 1, status: "active" })];
    await mountStock();
    await open("b");
    await review("Damaged", "-1");
    expect(screen.getByText("Active batch after: none")).toBeTruthy();
    expect(screen.getByText("Status after: Depleted")).toBeTruthy();
  });

  it("D3: Edit goes back to the fields with the text kept; Cancel closes", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", "-2", "dropped");
    await press("Edit");
    expect(screen.getByLabelText("Quantity change").props.value).toBe("-2");
    expect(screen.getByLabelText("Reason").props.value).toBe("dropped");
    expect(
      screen.getByRole("radio", { name: "Damaged" }).props.accessibilityState
        .selected,
    ).toBe(true);
    await press("Review change");
    await press("Cancel");
    expect(screen.queryByTestId(`adjust-form-${bid("b")}`)).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("D4: when a reload changes the batch under the preview the form goes back to the fields", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", "-4");
    expect(screen.getByText("Status after: Depleted")).toBeTruthy();
    // A sale takes 3 from B.
    server.batches[1]!.quantity_remaining = 1;
    await press("Refresh");
    expect(screen.queryByText(/^Status after/)).toBeNull();
    expect(
      screen.getByText("The batch changed. Check the numbers again"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Quantity change").props.value).toBe("-4");
    expect(screen.getByLabelText("Reason").props.value).toBe(
      "dropped in the store",
    );
    expect(
      screen.getByText("Cannot remove 4: only 1 left in this batch"),
    ).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("D4: a reload that changes nothing keeps the preview", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", "-2");
    await press("Refresh");
    expect(screen.getByText("Status after: Active")).toBeTruthy();
    expect(
      screen.queryByText("The batch changed. Check the numbers again"),
    ).toBeNull();
  });
});

// ---- E. confirming -----------------------------------------------------------

describe("E. confirming", () => {
  async function toPreview(
    letter = "b",
    category = "Damaged",
    change = "-2",
    reason = "dropped",
  ) {
    await mountStock();
    await open(letter);
    await review(category, change, reason);
  }

  it("E1: the body is exact and the reason is trimmed", async () => {
    await toPreview("b", "Damaged", "-2", "  dropped  ");
    await press("Confirm adjustment");
    expect(posts()).toHaveLength(1);
    const p = posts()[0]!;
    expect(p.path).toBe("rpc/adjust_stock");
    expect(Object.keys(p.body as object).sort()).toEqual([
      "adjustment_id",
      "batch_id",
      "category",
      "quantity_change",
      "reason",
    ]);
    expect(p.body).toEqual({
      batch_id: bid("b"),
      quantity_change: -2,
      category: "damaged",
      reason: "dropped",
      adjustment_id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    });
    expect(
      typeof (p.body as { quantity_change: unknown }).quantity_change,
    ).toBe("number");
  });

  it("E1: an unsigned change for Found is sent as a positive number", async () => {
    await mountStock();
    await open("a");
    await review("Found", "3", "found");
    await press("Confirm adjustment");
    expect(
      (posts()[0]!.body as { quantity_change: number }).quantity_change,
    ).toBe(3);
    expect((posts()[0]!.body as { category: string }).category).toBe("found");
  });

  it("E3: success closes the form, shows the signed result, and reloads with the new numbers and history", async () => {
    await toPreview();
    const loads = api.requests.length;
    await press("Confirm adjustment");
    expect(screen.getByText("Adjusted batch b0000000: -2")).toBeTruthy();
    expect(screen.queryByTestId(`adjust-form-${bid("b")}`)).toBeNull();
    expect(api.requests.length).toBe(loads + 1 + 3);
    expect(textsOf(card("b"))).toContain("Remaining: 2");
    expect(textsOf(card("b"))).toContain("-2 Damaged");
    expect(textsOf(card("b"))).toContain("Reason: dropped");
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    await press("Dismiss");
    expect(screen.queryByText("Adjusted batch b0000000: -2")).toBeNull();
  });

  it("E3: a positive result is signed with + and a revived batch moves to the live list", async () => {
    await mountStock();
    await open("a");
    await review("Found", "+3", "found");
    await press("Confirm adjustment");
    expect(screen.getByText("Adjusted batch a0000000: +3")).toBeTruthy();
    expect(textsOf(card("a"))).toContain("Status: Active");
    expect(textsOf(card("b"))).toContain("Status: Queued");
    const order = screen
      .getAllByText(/^Batch [0-9a-z]{8}$/)
      .map((t) => String(t.props.children));
    expect(order.slice(0, 2)).toEqual(["Batch a0000000", "Batch b0000000"]);
  });

  it("E3: the success message goes when the next form opens", async () => {
    await toPreview();
    await press("Confirm adjustment");
    await open("c");
    expect(screen.queryByText("Adjusted batch b0000000: -2")).toBeNull();
  });

  it("E2: two presses in the same frame send one request; while it runs the buttons are locked", async () => {
    await toPreview();
    const h = hold();
    server.hold = h.p;
    const confirm = screen.getByRole("button", { name: "Confirm adjustment" });
    await act(async () => {
      await fireEvent.press(confirm);
      await fireEvent.press(confirm);
    });
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Adjusting..." })).toBeTruthy();
    expect(isDisabled("Adjusting...")).toBe(true);
    expect(isDisabled("Edit")).toBe(true);
    expect(isDisabled("Cancel")).toBe(true);
    expect(isDisabled("Refresh")).toBe(true);
    for (const l of ["b", "c", "a"])
      expect(isDisabled(adjustLabel(l))).toBe(true);
    server.hold = null;
    await h.release();
    await settle();
    expect(posts()).toHaveLength(1);
    expect(isDisabled("Refresh")).toBe(false);
    expect(isDisabled(adjustLabel("b"))).toBe(false);
  });

  // ---- the error table ----

  const keeps: Array<[string, unknown, string]> = [
    [
      "kind forbidden",
      new AdminApiError("forbidden", undefined, { status: 403 }),
      "You are not allowed to do this",
    ],
    ["code 42501", code("42501"), "You are not allowed to do this"],
    [
      "code 22023",
      code("22023"),
      "The adjustment was rejected. Check the change, category and reason and try again",
    ],
    [
      "kind unauthorized",
      new AdminApiError("unauthorized"),
      "Your session ended. Sign out and sign in again.",
    ],
    [
      "kind server",
      new AdminApiError("server"),
      "Something went wrong. Try again.",
    ],
    [
      "kind bad_response",
      new AdminApiError("bad_response"),
      "Something went wrong. Try again.",
    ],
    ["code 23505", code("23505"), "Something went wrong. Try again."],
    ["another code", code("XX000"), "Something went wrong. Try again."],
    ["a plain error", new Error("boom"), "Something went wrong. Try again."],
  ];

  it.each(keeps)(
    "E4: %s keeps the form and its text with the message",
    async (_n, error, message) => {
      await toPreview();
      server.errors.post = [error];
      await press("Confirm adjustment");
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.getByText("Status after: Active")).toBeTruthy();
      expect(isDisabled("Confirm adjustment")).toBe(false);
      expect(isDisabled("Edit")).toBe(false);
      // The text is still there behind Edit.
      await press("Edit");
      expect(screen.getByLabelText("Quantity change").props.value).toBe("-2");
      expect(screen.getByLabelText("Reason").props.value).toBe("dropped");
    },
  );

  it("E4: the HTTP status never decides: a 500 with P0002 is Batch not found", async () => {
    await toPreview();
    server.errors.post = [
      new AdminApiError("server", undefined, { status: 500, code: "P0002" }),
    ];
    await press("Confirm adjustment");
    expect(screen.getByText("Batch not found")).toBeTruthy();
  });

  it.each([
    ["P0002", "Batch not found"],
    ["55000", "This batch cannot be adjusted yet"],
  ])(
    "E4: code %s closes the form and reloads the lists",
    async (c, message) => {
      await toPreview();
      const before = api.requests.length;
      server.errors.post = [code(c)];
      await press("Confirm adjustment");
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByTestId(`adjust-form-${bid("b")}`)).toBeNull();
      expect(api.requests.length).toBe(before + 1 + 3);
      expect(screen.queryByText(/^Adjusted batch/)).toBeNull();
    },
  );

  it("E4: code 23514 goes back to the fields, reloads and recomputes the errors", async () => {
    await toPreview("b", "Damaged", "-4");
    // A sale took 3 between the load and the confirm; the database refuses.
    server.batches[1]!.quantity_remaining = 1;
    server.errors.post = [code("23514")];
    const before = api.requests.length;
    await press("Confirm adjustment");
    expect(
      screen.getByText(
        "The batch changed and this change no longer fits. Check the numbers and try again",
      ),
    ).toBeTruthy();
    expect(api.requests.length).toBe(before + 1 + 3);
    expect(screen.getByLabelText("Quantity change").props.value).toBe("-4");
    expect(
      screen.getByText("Cannot remove 4: only 1 left in this batch"),
    ).toBeTruthy();
    expect(screen.queryByText(/^Status after/)).toBeNull();
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])(
    "E4: %s keeps the preview, hides Edit and Confirm resends the same body",
    async (_n, make) => {
      await toPreview();
      server.errors.post = [make()];
      await press("Confirm adjustment");
      // The connection is told, so the offline view shows until it is back.
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(
        screen.getByText("No answer from the server. Try again."),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "If you are not sure it went through, press Cancel and check the history under the batch.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Status after: Active")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(isDisabled("Confirm adjustment")).toBe(false);
      await press("Confirm adjustment");
      expect(posts()).toHaveLength(2);
      expect(posts()[1]!.body).toEqual(posts()[0]!.body);
      expect(screen.getByText("Adjusted batch b0000000: -2")).toBeTruthy();
    },
  );

  it("E5: the server applied the first call and lost the answer: the retry changes the stock once", async () => {
    await toPreview();
    server.loseAnswer = true;
    await press("Confirm adjustment");
    await advance(5000);
    expect(server.batches[1]!.quantity_remaining).toBe(2);
    await press("Confirm adjustment");
    expect(posts()).toHaveLength(2);
    const [first, second] = posts().map(
      (p) => (p.body as { adjustment_id: string }).adjustment_id,
    );
    expect(first).toBe(second);
    expect(server.batches[1]!.quantity_remaining).toBe(2);
    expect(server.batches[1]!.stock_adjustments).toHaveLength(1);
    expect(textsOf(card("b"))).toContain("Remaining: 2");
  });

  it("E5: Cancel after an unknown outcome closes the form and reloads so the history shows what happened", async () => {
    await toPreview();
    server.loseAnswer = true;
    await press("Confirm adjustment");
    await advance(5000);
    const before = api.requests.length;
    await press("Cancel");
    expect(screen.queryByTestId(`adjust-form-${bid("b")}`)).toBeNull();
    expect(api.requests.length).toBe(before + 3);
    expect(textsOf(card("b"))).toContain("-2 Damaged");
    expect(textsOf(card("b"))).toContain("Remaining: 2");
  });

  it("E5: reopening the form makes a new adjustment id; a success makes another", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", "-1", "one");
    await press("Confirm adjustment");
    await open("b");
    await review("Damaged", "-1", "one");
    await press("Cancel");
    await open("b");
    await review("Damaged", "-1", "one");
    await press("Confirm adjustment");
    const ids = posts().map(
      (p) => (p.body as { adjustment_id: string }).adjustment_id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(server.batches[1]!.quantity_remaining).toBe(2);
  });

  it("E5: Edit then Confirm after a rejected call keeps the same adjustment id", async () => {
    await toPreview();
    server.errors.post = [code("XX000")];
    await press("Confirm adjustment");
    await press("Confirm adjustment");
    const ids = posts().map(
      (p) => (p.body as { adjustment_id: string }).adjustment_id,
    );
    expect(ids[0]).toBe(ids[1]);
  });

  it("E: the offline view keeps the preview while a call is unanswered", async () => {
    await toPreview();
    server.loseAnswer = true;
    await press("Confirm adjustment");
    expect(screen.queryByLabelText("Quantity change")).toBeNull();
    expect(screen.queryByText("Status after: Active")).toBeNull();
    await advance(5000);
    expect(screen.getByText("Status after: Active")).toBeTruthy();
  });

  it("E: a reload while an unknown outcome is open does not throw the preview away", async () => {
    await toPreview();
    server.loseAnswer = true;
    await press("Confirm adjustment");
    await advance(5000);
    // The call had worked: the reload sees remaining 2 but the retry is still safe.
    await press("Refresh");
    expect(screen.getByText("Status after: Active")).toBeTruthy();
    expect(
      screen.queryByText("The batch changed. Check the numbers again"),
    ).toBeNull();
  });
});

// ---- F. no polling --------------------------------------------------------------

describe("F. no polling", () => {
  it("F: nothing is requested when time passes, with or without a form open", async () => {
    await mountStock();
    await open("b");
    await review("Damaged", "-2");
    const n = api.requests.length;
    await advance(10 * 60_000);
    expect(api.requests).toHaveLength(n);
  });
});
