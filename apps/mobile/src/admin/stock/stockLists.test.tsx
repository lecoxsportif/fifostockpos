import { router } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState, Share, StyleSheet } from "react-native";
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

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../components/BarcodeScanner/testing/camera-mock")
      .expoCameraMock,
);

// ---- fake server -----------------------------------------------------------

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown>;

const alertRow = (
  n: number,
  stock: number,
  threshold: number,
  o: Row = {},
) => ({
  id: uid(n),
  name: `Item ${String(n).padStart(4, "0")}`,
  unit: "bag",
  total_stock: stock,
  reorder_threshold: threshold,
  ...o,
});
const shopRow = (n: number, stock: number, target: number, o: Row = {}) => ({
  id: uid(n),
  name: `Item ${String(n).padStart(4, "0")}`,
  unit: "bag",
  total_stock: stock,
  target_stock: target,
  quantity_needed: target - stock,
  ...o,
});

interface Server {
  alerts: Row[];
  shopping: Row[];
  /** Errors (or raw bodies) for the next list requests, in order. */
  errors: unknown[];
  raw: unknown[];
  /** Waits for the next list requests, in order. */
  gates: Array<Promise<void>>;
}

const param = (path: string, name: string) =>
  new RegExp(`[?&]${name}=([^&]*)`).exec(path)?.[1];

const ok = (body: unknown): AdminResponse => ({
  status: 200,
  headers: { get: () => null },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

function serve(api: FakeAdminApi): Server {
  const server: Server = {
    alerts: [],
    shopping: [],
    errors: [],
    raw: [],
    gates: [],
  };
  api.request.mockImplementation(async (method: string, path: string) => {
    api.requests.push({ method, path, headers: {}, body: undefined });
    const gate = server.gates.shift();
    if (gate) await gate;
    const err = server.errors.shift();
    if (err) throw err;
    if (server.raw.length > 0) return ok(server.raw.shift());
    const all = path.startsWith("admin_low_stock")
      ? server.alerts
      : path.startsWith("admin_shopping_list")
        ? server.shopping
        : null;
    if (!all) throw new AdminApiError("server");
    const limit = Math.min(Number(param(path, "limit")), 1000);
    const offset = Number(param(path, "offset"));
    return ok(all.slice(offset, offset + limit));
  });
  return server;
}

// ---- harness ---------------------------------------------------------------

let api: FakeAdminApi;
let server: Server;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-18T09:30:00Z"));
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
  const view = await renderRouter("./app", { initialUrl: url });
  await settle();
  return view;
}
const mountAlerts = () => mount(ACCOUNTS.admin, "/admin/stock/alerts");
const mountShopping = () => mount(ACCOUNTS.admin, "/admin/stock/shopping-list");

const press = async (name: string) => {
  await fireEvent.press(screen.getByRole("button", { name }));
  await settle();
};
const pull = async () => {
  const { refreshControl } = screen.getByTestId("admin-scroll").props;
  await act(async () => {
    refreshControl.props.onRefresh();
  });
  await settle();
};
const textsOf = (el: Parameters<typeof within>[0]) =>
  within(el)
    .queryAllByText(/./)
    .map((t) => String(t.props.children));
const row = (name: string) => screen.getByRole("link", { name });
const listRequests = () => api.requests.length;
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
const shareSpy = () => jest.spyOn(Share, "share").mockResolvedValue(SHARED);
const SHARED = { action: Share.sharedAction, activityType: undefined };
const DISMISSED = { action: Share.dismissedAction, activityType: undefined };
const anyText = (re: RegExp) => screen.queryAllByText(re).length;

// ---- Stock home --------------------------------------------------------------

describe("A. Stock home", () => {
  it("shows Stock, Back and two buttons, and makes no request", async () => {
    await mount(ACCOUNTS.admin, "/admin/stock");
    expect(screen.getByRole("header", { name: "Stock" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(
      screen
        .getAllByRole("button")
        .map((b) => b.props.accessibilityLabel)
        .filter((l) => l !== "Sign out"),
    ).toEqual(["Back", "Low stock alerts", "Shopping list"]);
    expect(api.request).not.toHaveBeenCalled();
  });

  it("the buttons open the two screens", async () => {
    await mount(ACCOUNTS.admin, "/admin/stock");
    await press("Low stock alerts");
    expect(screen).toHavePathname("/admin/stock/alerts");
    expect(
      screen.getByRole("header", { name: "Low stock alerts" }),
    ).toBeTruthy();
    await press("Back");
    expect(screen).toHavePathname("/admin/stock");
    await press("Shopping list");
    expect(screen).toHavePathname("/admin/stock/shopping-list");
    expect(screen.getByRole("header", { name: "Shopping list" })).toBeTruthy();
  });

  it("the Admin home keeps its eight entries", async () => {
    await mount(ACCOUNTS.admin, "/admin");
    expect(screen.getAllByRole("link")).toHaveLength(8);
  });
});

// ---- Alerts -----------------------------------------------------------------

describe("B. Low stock alerts", () => {
  it("lists the rows of the view with name, unit, Stock and Reorder at", async () => {
    server.alerts = [alertRow(1, 3, 5, { name: "Rice", unit: "50kg bag" })];
    await mountAlerts();
    expect(
      screen.getByRole("header", { name: "Low stock alerts" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(textsOf(row("Rice"))).toEqual([
      "Rice",
      "50kg bag",
      "Stock 3",
      "Reorder at 5",
    ]);
  });

  it("asks admin_low_stock only, in name order, with limit and offset", async () => {
    await mountAlerts();
    expect(api.requests.map((r) => [r.method, r.path])).toEqual([
      [
        "GET",
        "admin_low_stock?select=id,name,unit,total_stock,reorder_threshold&order=name.asc,id.asc&limit=1000&offset=0",
      ],
    ]);
  });

  it("shows Out of stock for stock 0 and never for stock above 0", async () => {
    server.alerts = [
      alertRow(1, 0, 5, { name: "Empty" }),
      alertRow(2, 1, 5, { name: "Low" }),
    ];
    await mountAlerts();
    expect(textsOf(row("Empty"))).toContain("Out of stock");
    expect(textsOf(row("Empty"))).not.toContain("Stock 0");
    expect(textsOf(row("Low"))).toContain("Stock 1");
    expect(textsOf(row("Low"))).not.toContain("Out of stock");
  });

  it("shows exactly the rows the view returns (no second filter)", async () => {
    // The view leaves out stock == threshold, threshold 0 and inactive items; the screen
    // shows what it gets and nothing else.
    server.alerts = [alertRow(1, 2, 5, { name: "Only" })];
    await mountAlerts();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByText("No items are running low")).toBeNull();
  });

  it("a row opens the batches route of the item and is at least 48 dp high", async () => {
    server.alerts = [alertRow(7, 3, 5, { name: "Rice" })];
    await mountAlerts();
    expect(
      StyleSheet.flatten(row("Rice").props.style).minHeight,
    ).toBeGreaterThanOrEqual(48);
    await fireEvent.press(row("Rice"));
    await settle();
    expect(screen).toHavePathname(`/admin/stock/${uid(7)}`);
  });

  it("shows no money text", async () => {
    server.alerts = [alertRow(1, 0, 5)];
    await mountAlerts();
    expect(anyText(/GHS/)).toBe(0);
  });

  it("empty answer shows No items are running low", async () => {
    await mountAlerts();
    expect(screen.getByText("No items are running low")).toBeTruthy();
  });
});

// ---- Shopping list -----------------------------------------------------------

describe("C. Shopping list", () => {
  it("lists name, unit, Buy and Stock, target", async () => {
    server.shopping = [shopRow(1, 4, 10, { name: "Rice", unit: "50kg bag" })];
    await mountShopping();
    expect(screen.getByRole("header", { name: "Shopping list" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByText("Rice")).toBeTruthy();
    expect(screen.getByText("50kg bag")).toBeTruthy();
    expect(screen.getByText("Buy 6")).toBeTruthy();
    expect(screen.getByText("Stock 4, target 10")).toBeTruthy();
  });

  it("asks admin_shopping_list only, in name order", async () => {
    await mountShopping();
    expect(api.requests.map((r) => r.path)).toEqual([
      "admin_shopping_list?select=id,name,unit,total_stock,target_stock,quantity_needed&order=name.asc,id.asc&limit=1000&offset=0",
    ]);
  });

  it("stock 7, threshold 5, target 10 is Buy 3 here and not on the alerts", async () => {
    // The views decide: the item is only in the shopping view.
    server.shopping = [shopRow(1, 7, 10, { name: "Mid" })];
    await mountShopping();
    expect(screen.getByText("Buy 3")).toBeTruthy();
    await act(async () => router.replace("/admin/stock/alerts"));
    await settle();
    expect(screen.queryByText("Mid")).toBeNull();
    expect(screen.getByText("No items are running low")).toBeTruthy();
  });

  it("stock 0 and target 10 shows Buy 10", async () => {
    server.shopping = [shopRow(1, 0, 10)];
    await mountShopping();
    expect(screen.getByText("Buy 10")).toBeTruthy();
  });

  it("shows no money text", async () => {
    server.shopping = [shopRow(1, 0, 10)];
    await mountShopping();
    expect(anyText(/GHS/)).toBe(0);
  });

  it("empty answer shows Nothing to buy and a disabled Share that does not share", async () => {
    const spy = shareSpy();
    await mountShopping();
    expect(screen.getByText("Nothing to buy")).toBeTruthy();
    const share = screen.getByRole("button", { name: "Share" });
    expect(share.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(share);
    await settle();
    expect(spy).not.toHaveBeenCalled();
  });

  it("an empty answer after a refresh shows Nothing to buy again", async () => {
    server.shopping = [shopRow(1, 4, 10)];
    await mountShopping();
    expect(screen.getByText("Buy 6")).toBeTruthy();
    server.shopping = [];
    await pull();
    expect(screen.getByText("Nothing to buy")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Share" }).props.accessibilityState
        .disabled,
    ).toBe(true);
  });
});

// ---- Share --------------------------------------------------------------------

describe("D. Share", () => {
  it("shares the exact text once, with no title, and the button is at least 48 dp", async () => {
    const spy = shareSpy();
    server.shopping = [
      shopRow(1, 7, 99, {
        name: "Rice 50kg",
        unit: "50kg bag",
        quantity_needed: 12,
      }),
      shopRow(2, 8, 88, {
        name: "Sugar 1kg",
        unit: "1kg bag",
        quantity_needed: 4,
      }),
    ];
    await mountShopping();
    expect(
      StyleSheet.flatten(
        screen.getByRole("button", { name: "Share" }).props.style,
      ).minHeight,
    ).toBeGreaterThanOrEqual(48);
    await press("Share");
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(arg)).toEqual(["message"]);
    expect(arg.message).toBe(
      "Shopping list 2026-11-18\n\nRice 50kg (50kg bag): 12\nSugar 1kg (1kg bag): 4",
    );
  });

  it("holds only title, blank line and items: no GHS, stock or target", async () => {
    const spy = shareSpy();
    server.shopping = [shopRow(1, 1234, 5678, { quantity_needed: 4444 })];
    await mountShopping();
    await press("Share");
    const message = (spy.mock.calls[0]![0] as { message: string }).message;
    expect(message).not.toMatch(/GHS/);
    expect(message).not.toContain("1234");
    expect(message).not.toContain("5678");
    expect(message.split("\n")).toHaveLength(3);
  });

  it("1001 items are loaded in two requests, all shown and all shared", async () => {
    const spy = shareSpy();
    server.shopping = Array.from({ length: 1001 }, (_v, i) =>
      shopRow(i + 1, 0, 3),
    );
    await mountShopping();
    expect(api.requests.map((r) => param(r.path, "offset"))).toEqual([
      "0",
      "1000",
    ]);
    expect(api.requests.map((r) => param(r.path, "limit"))).toEqual([
      "1000",
      "1000",
    ]);
    expect(screen.getAllByText("Buy 3")).toHaveLength(1001);
    await press("Share");
    const lines = (spy.mock.calls[0]![0] as { message: string }).message.split(
      "\n",
    );
    expect(lines).toHaveLength(2 + 1001);
    expect(lines[2]).toBe("Item 0001 (bag): 3");
    expect(lines[1002]).toBe("Item 1001 (bag): 3");
  });

  it("exactly 1000 rows asks a second time and stops at the empty page", async () => {
    server.shopping = Array.from({ length: 1000 }, (_v, i) =>
      shopRow(i + 1, 0, 3),
    );
    await mountShopping();
    expect(listRequests()).toBe(2);
    expect(screen.getAllByText("Buy 3")).toHaveLength(1000);
  });

  it("two presses in the same frame share once; disabled while pending, enabled after", async () => {
    const gate = hold();
    const spy = jest
      .spyOn(Share, "share")
      .mockImplementation(() => gate.p.then(() => SHARED));
    server.shopping = [shopRow(1, 4, 10)];
    await mountShopping();
    const share = screen.getByRole("button", { name: "Share" });
    await act(async () => {
      fireEvent.press(share);
      fireEvent.press(share);
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Share" }).props.accessibilityState
        .disabled,
    ).toBe(true);
    await gate.release();
    expect(
      screen.getByRole("button", { name: "Share" }).props.accessibilityState
        .disabled,
    ).toBe(false);
  });

  it("a dismissed share sheet shows nothing", async () => {
    jest.spyOn(Share, "share").mockResolvedValue(DISMISSED);
    server.shopping = [shopRow(1, 4, 10)];
    await mountShopping();
    await press("Share");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("a rejected share shows the alert and the button works again", async () => {
    const spy = jest
      .spyOn(Share, "share")
      .mockRejectedValueOnce(new Error("x"));
    spy.mockResolvedValue(SHARED);
    server.shopping = [shopRow(1, 4, 10)];
    await mountShopping();
    await press("Share");
    expect(screen.getByText("Could not open the share sheet")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Share" }).props.accessibilityState
        .disabled,
    ).toBe(false);
    await press("Share");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Could not open the share sheet")).toBeNull();
  });

  it("shares the list as shown: a refresh that changes a quantity changes the text", async () => {
    const spy = shareSpy();
    server.shopping = [shopRow(1, 4, 10, { name: "Rice" })];
    await mountShopping();
    server.shopping = [shopRow(1, 1, 10, { name: "Rice" })];
    await pull();
    await press("Share");
    expect((spy.mock.calls[0]![0] as { message: string }).message).toBe(
      "Shopping list 2026-11-18\n\nRice (bag): 9",
    );
  });

  it("still shares the shown rows after a refresh that failed", async () => {
    const spy = shareSpy();
    server.shopping = [shopRow(1, 4, 10, { name: "Rice" })];
    await mountShopping();
    server.errors = [new AdminApiError("server")];
    await pull();
    expect(
      screen.getByText("Could not refresh. Showing the last list"),
    ).toBeTruthy();
    expect(screen.getByText("Buy 6")).toBeTruthy();
    await press("Share");
    expect((spy.mock.calls[0]![0] as { message: string }).message).toContain(
      "Rice (bag): 6",
    );
  });
});

// ---- Loading, errors, connection ------------------------------------------------

describe.each([
  ["alerts", mountAlerts, "/admin/stock/alerts"],
  ["shopping list", mountShopping, "/admin/stock/shopping-list"],
] as const)("E. %s load, errors and refresh", (_name, mountIt, _url) => {
  const rowsOf = (which: "alerts" | "shopping", n: number) => {
    if (which === "alerts")
      server.alerts = [alertRow(1, n, 99, { name: "Rice" })];
    else server.shopping = [shopRow(1, n, 99, { name: "Rice" })];
  };
  const which = _name === "alerts" ? "alerts" : "shopping";
  const shows = (n: number) =>
    which === "alerts"
      ? screen.queryByText(`Stock ${n}`)
      : screen.queryByText(`Stock ${n}, target 99`);

  it("shows Loading... during the first load", async () => {
    const gate = hold();
    server.gates = [gate.p];
    rowsOf(which, 3);
    await mountIt();
    expect(screen.getByText("Loading...")).toBeTruthy();
    await gate.release();
    expect(screen.queryByText("Loading...")).toBeNull();
    expect(shows(3)).toBeTruthy();
  });

  it("a failed first load shows the message and Try again asks again", async () => {
    rowsOf(which, 3);
    server.errors = [new AdminApiError("server")];
    await mountIt();
    expect(screen.getByText("Could not load the list")).toBeTruthy();
    expect(shows(3)).toBeNull();
    await press("Try again");
    expect(listRequests()).toBe(2);
    expect(screen.queryByText("Could not load the list")).toBeNull();
    expect(shows(3)).toBeTruthy();
  });

  it.each([
    ["an object", "{}"],
    [
      "a row without a name",
      JSON.stringify([{ id: "x", unit: "u", total_stock: 1 }]),
    ],
    [
      "a decimal quantity",
      JSON.stringify([
        {
          id: "x",
          name: "n",
          unit: "u",
          total_stock: 1.5,
          reorder_threshold: 2,
          target_stock: 3,
          quantity_needed: 2,
        },
      ]),
    ],
    ["not json", "<html>"],
  ])(
    "a 200 with %s shows the same message and no half list",
    async (_n, body) => {
      rowsOf(which, 3);
      server.raw = [body];
      await mountIt();
      expect(screen.getByText("Could not load the list")).toBeTruthy();
      expect(screen.queryByText("Rice")).toBeNull();
    },
  );

  it("one bad row in a good page shows no rows at all", async () => {
    server.raw = [
      JSON.stringify([
        alertRow(1, 1, 5),
        shopRow(2, 1, 5),
        { ...alertRow(3, 1, 5), id: 3 },
      ]),
    ];
    await mountIt();
    expect(screen.getByText("Could not load the list")).toBeTruthy();
    expect(screen.queryByText("Item 0001")).toBeNull();
  });

  it("offline shows the message and Try again; back online the list returns; the error is reported", async () => {
    rowsOf(which, 3);
    await mountIt();
    server.errors = [new AdminApiError("offline")];
    await pull();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("Rice")).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(shows(3)).toBeTruthy();
  });

  it("a timeout also takes the screen offline", async () => {
    await mountIt();
    server.errors = [new AdminApiError("timeout")];
    await pull();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("pulling down asks again and replaces the rows", async () => {
    rowsOf(which, 3);
    await mountIt();
    expect(shows(3)).toBeTruthy();
    rowsOf(which, 2);
    await pull();
    expect(listRequests()).toBe(2);
    expect(shows(3)).toBeNull();
    expect(shows(2)).toBeTruthy();
  });

  it("asks again when the screen gets focus, and never by a timer", async () => {
    rowsOf(which, 3);
    await mountIt();
    await advance(5 * 60_000);
    expect(listRequests()).toBe(1);
    await act(async () => router.push("/admin/stock"));
    await settle();
    await advance(60_000);
    expect(listRequests()).toBe(1);
    await act(async () => router.back());
    await settle();
    expect(listRequests()).toBe(2);
  });

  it("a refresh that fails keeps the rows and says so; the next success clears it", async () => {
    rowsOf(which, 3);
    await mountIt();
    server.errors = [new AdminApiError("server")];
    await pull();
    expect(
      screen.getByText("Could not refresh. Showing the last list"),
    ).toBeTruthy();
    expect(shows(3)).toBeTruthy();
    await pull();
    expect(
      screen.queryByText("Could not refresh. Showing the last list"),
    ).toBeNull();
  });

  it("a stale answer never replaces a newer one", async () => {
    rowsOf(which, 3);
    await mountIt();
    const first = hold();
    const second = hold();
    server.gates = [first.p, second.p];
    rowsOf(which, 1);
    await pull(); // first refresh, answers late with stock 1
    rowsOf(which, 2);
    await pull(); // second refresh, answers first with stock 2
    await second.release();
    expect(shows(2)).toBeTruthy();
    await first.release();
    expect(shows(2)).toBeTruthy();
    expect(shows(1)).toBeNull();
  });

  it("unmounting while a request is open does not throw", async () => {
    const gate = hold();
    server.gates = [gate.p];
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const view = await mountIt();
    await act(async () => view.unmount());
    await gate.release();
    expect(errors).not.toHaveBeenCalled();
  });
});

// ---- Access -------------------------------------------------------------------

describe("F. access", () => {
  const inactiveAdmin: Account = {
    ...ACCOUNTS.admin,
    profile: { role: "admin", active: false },
  };
  const users = [
    ["signed out", null, "/sign-in"],
    ["cashier", ACCOUNTS.cashier, "/pos"],
    ["buyer", ACCOUNTS.buyer, "/intake"],
    ["inactive", ACCOUNTS.inactive, "/no-access"],
    ["inactive admin", inactiveAdmin, "/no-access"],
  ] as Array<[string, Account | null, string]>;
  it.each(
    users.flatMap(([n, u, h]) =>
      ["/admin/stock/alerts", "/admin/stock/shopping-list", "/admin/stock"].map(
        (url) => [n, url, u, h] as const,
      ),
    ),
  )(
    "%s opening %s ends on the role home with no request",
    async (_n, url, user, home) => {
      await mount(user, url);
      await advance(60_000);
      expect(screen).toHavePathname(home);
      expect(api.request).not.toHaveBeenCalled();
      expect(api.count).not.toHaveBeenCalled();
    },
  );
});
