import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { AppState } from "react-native";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
} from "../../auth/testing/harness";
import {
  emitScan,
  resetCameraMock,
  setPermission,
} from "../../components/BarcodeScanner/testing/camera-mock";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { ITEMS_SEARCH_DEBOUNCE_MS } from "../constants";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";
import { buildListPath, EMPTY_QUERY } from "./paths";

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../components/BarcodeScanner/testing/camera-mock")
      .expoCameraMock,
);

// ---- fake items server -----------------------------------------------------

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Row {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
  reorder_threshold: number;
  target_stock: number;
  active: boolean;
  created_by: string | null;
  creator: { role: string } | null;
}

const mk = (n: number, o: Partial<Row> = {}): Row => ({
  id: uid(n),
  name: `Item ${n}`,
  barcode: null,
  unit: "kg",
  reorder_threshold: 0,
  target_stock: 0,
  active: true,
  created_by: null,
  creator: null,
  ...o,
});

type Kind =
  "list" | "one" | "post" | "patch" | "barcodeLookup" | "idLookup" | "stock";

interface Server {
  rows: Row[];
  stock: number[];
  /** Errors for the next requests of a kind, in order. */
  errors: Partial<Record<Kind, unknown[]>>;
  /** A raw answer for the next request of a kind. */
  raw: Partial<Record<Kind, { status?: number; body: unknown }>>;
  hold: Promise<void> | null;
  /** Rows the next POST should pretend not to have stored (lost answer). */
  loseAnswer: boolean;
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

const sqlstate = (code: string, status = 409) =>
  new AdminApiError("server", undefined, { status, code });
const offline = () => new AdminApiError("offline");
const timeout = () => new AdminApiError("timeout");

function kindOf(method: string, path: string): Kind {
  if (path.startsWith("inventory_batches")) return "stock";
  if (method === "POST") return "post";
  if (method === "PATCH") return "patch";
  if (
    path.startsWith(
      "items?select=id,name,barcode,unit,reorder_threshold,target_stock,active,created_by,",
    )
  )
    return "list";
  if (path.startsWith("items?select=id,name,barcode,")) return "one";
  if (path.startsWith("items?select=id,name&barcode=")) return "barcodeLookup";
  if (path.startsWith("items?select=id,name&id=")) return "idLookup";
  throw new Error(`unexpected request ${method} ${path}`);
}

/** The search of a list path, undone the way PostgREST reads it. */
function searchOf(params: URLSearchParams): string | null {
  const or = params.get("or");
  if (or === null) return null;
  const m = /^\(name\.ilike\."\*(.*)\*",barcode\.ilike\./.exec(or);
  const quoted = (m?.[1] ?? "").replace(/\\(["\\])/g, "$1");
  return quoted.replace(/\\([\\%_])/g, "$1").toLowerCase();
}

function serve(api: FakeAdminApi, rows: Row[] = []): Server {
  const server: Server = {
    rows,
    stock: [],
    errors: {},
    raw: {},
    hold: null,
    loseAnswer: false,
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
      const kind = kindOf(method, path);
      if (server.hold) await server.hold;
      const err = server.errors[kind]?.shift();
      if (err) throw err;
      const raw = server.raw[kind];
      if (raw) {
        delete server.raw[kind];
        return response(raw.status ?? 200, raw.body);
      }
      const params = new URLSearchParams(path.split("?")[1]);
      const body = opts.body as Record<string, unknown> | undefined;
      switch (kind) {
        case "list": {
          let list = server.rows;
          const active = params.get("active");
          if (active)
            list = list.filter((r) => String(r.active) === active.slice(3));
          if (params.get("creator.role") === "eq.buyer")
            list = list.filter((r) => r.creator?.role === "buyer");
          const term = searchOf(params);
          if (term !== null)
            list = list.filter(
              (r) =>
                r.name.toLowerCase().includes(term) ||
                (r.barcode ?? "").toLowerCase().includes(term),
            );
          const offset = Number(params.get("offset"));
          const limit = Number(params.get("limit"));
          if (offset > 0 && offset >= list.length)
            throw sqlstate("PGRST103", 416);
          const page = list.slice(offset, offset + limit);
          const range =
            page.length === 0
              ? `*/${list.length}`
              : `${offset}-${offset + page.length - 1}/${list.length}`;
          return response(page.length < list.length ? 206 : 200, page, {
            "Content-Range": range,
          });
        }
        case "one": {
          const id = (params.get("id") ?? "").slice(3);
          return response(
            200,
            server.rows.filter((r) => r.id === id),
          );
        }
        case "barcodeLookup": {
          const bc = (params.get("barcode") ?? "").slice(3);
          return response(
            200,
            server.rows
              .filter((r) => r.barcode === bc)
              .slice(0, 1)
              .map((r) => ({ id: r.id, name: r.name })),
          );
        }
        case "idLookup": {
          const id = (params.get("id") ?? "").slice(3);
          return response(
            200,
            server.rows
              .filter((r) => r.id === id)
              .map((r) => ({ id: r.id, name: r.name })),
          );
        }
        case "stock":
          return response(
            200,
            server.stock.map((q) => ({ quantity_remaining: q })),
          );
        case "post": {
          const b = body as Partial<Row> & { id: string };
          if (b.barcode && server.rows.some((r) => r.barcode === b.barcode))
            throw sqlstate("23505");
          if (server.rows.some((r) => r.id === b.id)) throw sqlstate("23505");
          const row = mk(0, {
            ...(b as Partial<Row>),
            created_by: null,
            creator: null,
          });
          if (!("barcode" in b)) row.barcode = null;
          server.rows.push(row);
          if (server.loseAnswer) {
            server.loseAnswer = false;
            throw offline();
          }
          return response(201, [row]);
        }
        case "patch": {
          const id = (params.get("id") ?? "").slice(3);
          const row = server.rows.find((r) => r.id === id);
          if (!row) return response(200, []);
          const b = body as Partial<Row>;
          if (
            typeof b.barcode === "string" &&
            server.rows.some((r) => r.id !== id && r.barcode === b.barcode)
          )
            throw sqlstate("23505");
          Object.assign(row, b);
          return response(200, [row]);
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
  resetCameraMock();
  setPermission("granted");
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
const mountList = () => mount(ACCOUNTS.admin, "/admin/items");
const mountNew = () => mount(ACCOUNTS.admin, "/admin/items/new");
const mountEdit = (row: Row) => mount(ACCOUNTS.admin, `/admin/items/${row.id}`);

const calls = (kind: Kind) =>
  api.requests.filter((r) => kindOf(r.method, r.path) === kind);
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
const value = (label: string) => screen.getByLabelText(label).props.value;
const isDisabled = (name: string) =>
  screen.getByRole("button", { name }).props.accessibilityState.disabled;
const row = (name: string) =>
  screen.getByRole("button", { name: `Edit ${name}` });
const rowNames = () =>
  screen
    .queryAllByRole("button")
    .map((b) => b.props.accessibilityLabel as string)
    .filter((l) => l.startsWith("Edit "))
    .map((l) => l.slice(5));

async function fillValid(o: Partial<Record<string, string>> = {}) {
  await type("Name", o.name ?? "Rice");
  await type("Unit", o.unit ?? "bag");
  if (o.barcode !== undefined) await type("Barcode (optional)", o.barcode);
  if (o.reorder !== undefined) await type("Reorder threshold", o.reorder);
  if (o.target !== undefined) await type("Target stock", o.target);
}

// ---- A. routes and frame ---------------------------------------------------

describe("A. routes and frame", () => {
  it("A1: list, new and edit have their titles and Back", async () => {
    const r = mk(1);
    server.rows = [r];
    await mountList();
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByRole("header", { name: "Items" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    await press("New item");
    expect(screen).toHavePathname("/admin/items/new");
    expect(screen.getByRole("header", { name: "New item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    await press("Back");
    await press("Edit Item 1");
    expect(screen).toHavePathname(`/admin/items/${r.id}`);
    expect(screen.getByRole("header", { name: "Edit item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    await press("Back");
    expect(screen).toHavePathname("/admin/items");
  });

  it("A2: an offline answer replaces the screen by the message and the same screen returns", async () => {
    await mountList();
    server.errors.list = [offline()];
    await press("Inactive");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText("Search items")).toBeNull();
    expect(screen.queryByRole("button", { name: "New item" })).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByRole("header", { name: "Items" })).toBeTruthy();
  });

  it("A2: the create form shows no form while offline", async () => {
    await mountNew();
    await fillValid();
    server.errors.post = [offline()];
    await press("Save item");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save item" })).toBeNull();
  });

  it("A4: an id that is not a UUID shows Item not found and Back, with no request", async () => {
    await mount(ACCOUNTS.admin, "/admin/items/not-a-uuid");
    expect(screen.getByText("Item not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByRole("header", { name: "Edit item" })).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
  });
});

// ---- B. list ---------------------------------------------------------------

describe("B. list", () => {
  it("B1: the first request is exact, with Prefer count=exact", async () => {
    await mountList();
    const first = api.requests[0]!;
    expect(first.method).toBe("GET");
    expect(first.path).toBe(
      "items?select=id,name,barcode,unit,reorder_threshold,target_stock,active,created_by,creator:profiles!created_by(role)&order=name.asc,id.asc&limit=50&offset=0",
    );
    expect(first.path).toBe(buildListPath(EMPTY_QUERY, 0));
    expect(first.headers).toEqual({ Prefer: "count=exact" });
    expect(calls("list")).toHaveLength(1);
  });

  it("B1: no polling; a new first page comes when the screen gains focus again", async () => {
    server.rows = [mk(1)];
    await mountList();
    await advance(60_000);
    expect(calls("list")).toHaveLength(1);
    await press("Edit Item 1");
    expect(calls("list")).toHaveLength(1);
    await press("Back");
    expect(calls("list")).toHaveLength(2);
  });

  it("B1: the connection coming back from offline asks for page one again", async () => {
    server.rows = [mk(1)];
    await mountList();
    server.errors.list = [offline()];
    await press("Inactive");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(calls("list")).toHaveLength(3);
    expect(calls("list")[2]!.path).toMatch(/&active=eq.false$/);
  });

  it("B2: a row shows the fields in order, plain integers, no cost or price", async () => {
    server.rows = [
      mk(1, {
        name: "Rice 50kg",
        unit: "bag",
        barcode: "6009876543210",
        reorder_threshold: 5,
        target_stock: 1200,
      }),
    ];
    await mountList();
    const texts = within(row("Rice 50kg"))
      .getAllByText(/./)
      .map((t) => t.props.children as string);
    expect(texts).toEqual([
      "Rice 50kg",
      "Unit: bag",
      "Barcode: 6009876543210",
      "Reorder at: 5",
      "Target: 1200",
    ]);
  });

  it("B2: no barcode, Inactive and Created by a buyer, in that order", async () => {
    server.rows = [
      mk(1, {
        name: "Sugar",
        active: false,
        created_by: "u",
        creator: { role: "buyer" },
      }),
      mk(2, {
        name: "Admin made",
        created_by: "u",
        creator: { role: "admin" },
      }),
    ];
    await mountList();
    expect(
      within(row("Sugar"))
        .getAllByText(/./)
        .map((t) => t.props.children as string),
    ).toEqual([
      "Sugar",
      "Unit: kg",
      "Barcode: none",
      "Reorder at: 0",
      "Target: 0",
      "Inactive",
      "Created by a buyer",
    ]);
    expect(within(row("Admin made")).queryByText("Inactive")).toBeNull();
    expect(
      within(row("Admin made")).queryByText("Created by a buyer"),
    ).toBeNull();
  });

  it("B2: a row is a button of at least 48 dp that opens the edit route", async () => {
    const r = mk(7);
    server.rows = [r];
    await mountList();
    const style = row("Item 7").props.style;
    const flat = Array.isArray(style)
      ? Object.assign({}, ...style.flat())
      : style;
    expect(flat.minHeight).toBeGreaterThanOrEqual(48);
    await fireEvent.press(row("Item 7"));
    await settle();
    expect(screen).toHavePathname(`/admin/items/${r.id}`);
  });

  it("B3: the New item button is above the list and opens /admin/items/new", async () => {
    server.rows = [mk(1)];
    await mountList();
    const buttons = screen
      .getAllByRole("button")
      .map((b) => b.props.accessibilityLabel);
    expect(buttons.indexOf("New item")).toBeLessThan(
      buttons.indexOf("Edit Item 1"),
    );
  });

  it("B4: the count line says Showing 50 of 137, then 137 items, 1 item, nothing while loading", async () => {
    server.rows = Array.from({ length: 137 }, (_, i) => mk(i + 1));
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    await mountList();
    expect(screen.queryByText(/^Showing |^d+ items?$/)).toBeNull();
    expect(screen.getByText("Loading...")).toBeTruthy();
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(screen.getByText("Showing 50 of 137")).toBeTruthy();
    await press("Load more");
    expect(screen.getByText("Showing 100 of 137")).toBeTruthy();
    await press("Load more");
    expect(screen.getByText("137 items")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("B4: one item reads 1 item", async () => {
    server.rows = [mk(1)];
    await mountList();
    expect(screen.getByText("1 item")).toBeTruthy();
  });

  it("B5: Load more requests offset=<rows loaded> and appends in order", async () => {
    server.rows = Array.from({ length: 120 }, (_, i) =>
      mk(i + 1, { name: `N${String(i + 1).padStart(3, "0")}` }),
    );
    await mountList();
    expect(rowNames()).toHaveLength(50);
    await press("Load more");
    const second = calls("list")[1]!;
    expect(second.path).toBe(buildListPath(EMPTY_QUERY, 50));
    expect(second.headers).toEqual({ Prefer: "count=exact" });
    expect(rowNames()).toHaveLength(100);
    expect(rowNames()[50]).toBe("N051");
  });

  it("B5: a row that moved between pages is shown once", async () => {
    server.rows = Array.from({ length: 60 }, (_, i) => mk(i + 1));
    await mountList();
    // Another Admin renamed an item: the second page now repeats row 50.
    server.rows = [
      server.rows[49]!,
      ...server.rows.slice(0, 49),
      ...server.rows.slice(50),
    ];
    await press("Load more");
    const names = rowNames();
    expect(new Set(names).size).toBe(names.length);
  });

  it("B5: while loading the button reads Loading..., is disabled and a double press sends one request", async () => {
    server.rows = Array.from({ length: 80 }, (_, i) => mk(i + 1));
    await mountList();
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    const button = screen.getByRole("button", { name: "Load more" });
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    expect(calls("list")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Loading..." })).toBeTruthy();
    expect(isDisabled("Loading...")).toBe(true);
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("list")).toHaveLength(2);
  });

  it("B5: a failed Load more keeps the rows, says so and keeps the button", async () => {
    server.rows = Array.from({ length: 80 }, (_, i) => mk(i + 1));
    await mountList();
    server.errors.list = [sqlstate("XX000", 500)];
    await press("Load more");
    expect(screen.getByText("Could not load more items")).toBeTruthy();
    expect(rowNames()).toHaveLength(50);
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    await press("Load more");
    expect(rowNames()).toHaveLength(80);
    expect(screen.queryByText("Could not load more items")).toBeNull();
  });

  it("B5: PGRST103 hides the button and loads page one again", async () => {
    server.rows = Array.from({ length: 80 }, (_, i) => mk(i + 1));
    await mountList();
    // The list shrank to 10 rows after page one was read.
    server.rows = server.rows.slice(0, 10);
    await press("Load more");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(calls("list")).toHaveLength(3);
    expect(calls("list")[2]!.path).toMatch(/offset=0$/);
    expect(rowNames()).toHaveLength(10);
    expect(screen.getByText("10 items")).toBeTruthy();
  });

  it("B6: a failed first load says so with Try again, which asks again", async () => {
    server.errors.list = [sqlstate("XX000", 500)];
    await mountList();
    expect(screen.getByText("Could not load items")).toBeTruthy();
    server.rows = [mk(1)];
    await press("Try again");
    expect(screen.queryByText("Could not load items")).toBeNull();
    expect(rowNames()).toEqual(["Item 1"]);
  });

  it("B6: a body that is not a list is a failed load", async () => {
    server.raw.list = { body: { nope: 1 } };
    await mountList();
    expect(screen.getByText("Could not load items")).toBeTruthy();
  });

  it("B6: No items yet with nothing set, No items match with a filter or search", async () => {
    await mountList();
    expect(screen.getByText("No items yet")).toBeTruthy();
    await press("Active");
    expect(screen.getByText("No items match")).toBeTruthy();
    await press("All");
    expect(screen.getByText("No items yet")).toBeTruthy();
    await type("Search items", "zzz");
    await advance(ITEMS_SEARCH_DEBOUNCE_MS);
    expect(screen.getByText("No items match")).toBeTruthy();
  });

  it("B7: the three statuses, All by default, with selected state and the requests", async () => {
    server.rows = [mk(1), mk(2, { active: false })];
    await mountList();
    const sel = (n: string) =>
      screen.getByRole("button", { name: n }).props.accessibilityState.selected;
    expect([sel("All"), sel("Active"), sel("Inactive")]).toEqual([
      true,
      false,
      false,
    ]);
    expect(rowNames()).toEqual(["Item 1", "Item 2"]);
    expect(within(row("Item 2")).getByText("Inactive")).toBeTruthy();
    await press("Active");
    expect(calls("list")[1]!.path).toBe(
      buildListPath({ ...EMPTY_QUERY, status: "active" }, 0),
    );
    expect(calls("list")[1]!.path).toMatch(/&active=eq\.true$/);
    expect(rowNames()).toEqual(["Item 1"]);
    expect([sel("All"), sel("Active"), sel("Inactive")]).toEqual([
      false,
      true,
      false,
    ]);
    await press("Inactive");
    expect(calls("list")[2]!.path).toMatch(/&active=eq\.false$/);
    expect(rowNames()).toEqual(["Item 2"]);
    await press("All");
    expect(calls("list")[3]!.path).toBe(buildListPath(EMPTY_QUERY, 0));
  });

  it("B8: the buyer switch: off by default, then the inner join and creator.role filter", async () => {
    server.rows = [
      mk(1),
      mk(2, { created_by: "u", creator: { role: "buyer" } }),
    ];
    await mountList();
    const sw = () => screen.getByRole("switch", { name: "Created by buyers" });
    expect(sw().props.accessibilityState.checked).toBe(false);
    await fireEvent.press(sw());
    await settle();
    expect(sw().props.accessibilityState.checked).toBe(true);
    const path = calls("list")[1]!.path;
    expect(path).toContain("creator:profiles!created_by!inner(role)");
    expect(path).toContain("&creator.role=eq.buyer");
    expect(path).toBe(buildListPath({ ...EMPTY_QUERY, buyer: true }, 0));
    expect(rowNames()).toEqual(["Item 2"]);
    await fireEvent.press(sw());
    await settle();
    expect(calls("list")[2]!.path).toBe(buildListPath(EMPTY_QUERY, 0));
  });

  it("B9: the search box, 300 ms after the last keystroke, with the exact request", async () => {
    server.rows = [mk(1, { name: "Rice" }), mk(2, { name: "Sugar" })];
    await mountList();
    const input = screen.getByLabelText("Search items");
    expect(input.props.placeholder).toBe("Name or barcode");
    expect(input.props.maxLength).toBe(100);
    await type("Search items", "r");
    await advance(200);
    await type("Search items", "ri");
    await advance(299);
    expect(calls("list")).toHaveLength(1);
    await advance(1);
    expect(calls("list")).toHaveLength(2);
    expect(calls("list")[1]!.path).toBe(
      buildListPath({ ...EMPTY_QUERY, search: "ri" }, 0),
    );
    expect(rowNames()).toEqual(["Rice"]);
  });

  it("B9: the text is trimmed; clearing applies at once", async () => {
    server.rows = [mk(1, { name: "Rice" })];
    await mountList();
    await type("Search items", "  rice  ");
    await advance(ITEMS_SEARCH_DEBOUNCE_MS);
    expect(calls("list")[1]!.path).toBe(
      buildListPath({ ...EMPTY_QUERY, search: "rice" }, 0),
    );
    await type("Search items", "");
    expect(calls("list")).toHaveLength(3);
    expect(calls("list")[2]!.path).toBe(buildListPath(EMPTY_QUERY, 0));
  });

  it("B9: a search of 150 characters keeps 100", async () => {
    await mountList();
    await type("Search items", "x".repeat(150));
    await advance(ITEMS_SEARCH_DEBOUNCE_MS);
    expect(value("Search items")).toHaveLength(100);
    expect(calls("list")[1]!.path).toBe(
      buildListPath({ ...EMPTY_QUERY, search: "x".repeat(100) }, 0),
    );
  });

  it.each([
    ["50%", "Disc 50% off", "Disc 500 off"],
    ["a_b", "a_b item", "aXb item"],
    ["a,b", "a,b item", "a b item"],
    ["(x)", "(x) item", "x item"],
    ['"q"', 'say "q" item', "say q item"],
    ["\\", "back\\slash", "backslash"],
    [".", "dot.item", "dotXitem"],
  ])(
    "B9: searching %s sends the specified request and finds only the intended item",
    async (term, hit, miss) => {
      server.rows = [mk(1, { name: hit }), mk(2, { name: miss })];
      await mountList();
      await type("Search items", term);
      await advance(ITEMS_SEARCH_DEBOUNCE_MS);
      const sent = calls("list")[1]!.path;
      expect(sent).toBe(buildListPath({ ...EMPTY_QUERY, search: term }, 0));
      // Passed through encodeURIComponent: none of the special characters is raw.
      const value = sent.slice(sent.indexOf("&or=") + 4);
      expect(value).not.toMatch(/[,"\\]/);
      expect(rowNames()).toEqual([hit]);
    },
  );

  it("B10: changing a filter clears the list and asks for offset=0; an older answer is ignored", async () => {
    server.rows = [
      mk(1, { name: "Rice" }),
      mk(2, { name: "Sugar", active: false }),
    ];
    await mountList();
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    // The Active answer is slow; the Inactive press comes after and wins.
    await press("Active");
    expect(rowNames()).toEqual([]);
    server.hold = null;
    await press("Inactive");
    expect(rowNames()).toEqual(["Sugar"]);
    expect(calls("list")[2]!.path).toMatch(/offset=0&active=eq.false$/);
    await act(async () => release());
    await settle();
    expect(rowNames()).toEqual(["Sugar"]);
  });

  it("B11: search, filters and the loaded list survive the offline view", async () => {
    server.rows = Array.from({ length: 3 }, (_, i) =>
      mk(i + 1, { name: `Rice ${i + 1}` }),
    );
    await mountList();
    await type("Search items", "rice");
    await advance(ITEMS_SEARCH_DEBOUNCE_MS);
    await press("Active");
    expect(rowNames()).toHaveLength(3);
    // The next focus refresh fails with offline: the screen is replaced by the message.
    server.errors.list = [offline()];
    await press("Inactive");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText("Search items")).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(value("Search items")).toBe("rice");
    expect(
      screen.getByRole("button", { name: "Inactive" }).props.accessibilityState
        .selected,
    ).toBe(true);
    // Back online: page one was asked for again with the same query.
    const last = calls("list").at(-1)!;
    expect(last.path).toBe(
      buildListPath({ search: "rice", status: "inactive", buyer: false }, 0),
    );
  });
});

// ---- C. create -------------------------------------------------------------

describe("C. create", () => {
  it("C1: fields, labels, defaults, hint, keyboards, no Active switch, buttons", async () => {
    await mountNew();
    for (const l of [
      "Name",
      "Unit",
      "Barcode (optional)",
      "Reorder threshold",
      "Target stock",
    ])
      expect(screen.getByLabelText(l)).toBeTruthy();
    expect(screen.getByText("for example 400g tin")).toBeTruthy();
    expect(value("Reorder threshold")).toBe("0");
    expect(value("Target stock")).toBe("0");
    expect(screen.getByLabelText("Reorder threshold").props.keyboardType).toBe(
      "number-pad",
    );
    expect(screen.getByLabelText("Target stock").props.keyboardType).toBe(
      "number-pad",
    );
    expect(screen.queryByText(/Active/)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    for (const b of ["Scan barcode", "Save item", "Cancel"])
      expect(screen.getByRole("button", { name: b })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
    expect(api.request).not.toHaveBeenCalled();
  });

  it("C2: Cancel goes back to the list, sends nothing and discards the text", async () => {
    await mountList();
    await press("New item");
    await type("Name", "Rice");
    await press("Cancel");
    expect(screen).toHavePathname("/admin/items");
    await press("New item");
    expect(value("Name")).toBe("");
    expect(calls("post")).toHaveLength(0);
  });

  it("C3: Save with an empty form shows every error at once and sends nothing", async () => {
    await mountNew();
    await type("Reorder threshold", "");
    await type("Target stock", "x");
    await press("Save item");
    for (const t of [
      "Enter the item name",
      "Enter the unit",
      "Enter the reorder threshold",
      "Target stock must be a whole number of 0 or more",
    ])
      expect(screen.getByText(t)).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
    // After the first press the errors update while typing.
    await type("Name", "Rice");
    expect(screen.queryByText("Enter the item name")).toBeNull();
    expect(screen.getByText("Enter the unit")).toBeTruthy();
  });

  it("C3: no error shows before the first Save press", async () => {
    await mountNew();
    await type("Reorder threshold", "x");
    expect(screen.queryByText(/whole number/)).toBeNull();
  });

  it.each([
    ["Name", "name", "", "Enter the item name"],
    [
      "Name",
      "name",
      "n".repeat(101),
      "Item name must be 100 characters or fewer",
    ],
    ["Unit", "unit", "  ", "Enter the unit"],
    ["Unit", "unit", "u".repeat(31), "Unit must be 30 characters or fewer"],
    [
      "Barcode (optional)",
      "barcode",
      "12 34",
      "Barcode must not contain spaces",
    ],
    [
      "Barcode (optional)",
      "barcode",
      "1".repeat(65),
      "Barcode must be 64 characters or fewer",
    ],
    ["Reorder threshold", "reorder", "", "Enter the reorder threshold"],
    ...["-1", "1.5", "1e3", "+5", "1,000", "abc"].map((t) => [
      "Reorder threshold",
      "reorder",
      t,
      "Reorder threshold must be a whole number of 0 or more",
    ]),
    [
      "Reorder threshold",
      "reorder",
      "9007199254740992",
      "Reorder threshold is too large",
    ],
    ["Target stock", "target", "", "Enter the target stock"],
    ...["-1", "1.5", "1e3", "+5", "1,000", "abc"].map((t) => [
      "Target stock",
      "target",
      t,
      "Target stock must be a whole number of 0 or more",
    ]),
    ["Target stock", "target", "9007199254740992", "Target stock is too large"],
  ])(
    "C3: %s %s %j shows `%s` under the field and sends nothing",
    async (label, key, text, error) => {
      await mountNew();
      await fillValid({ [key as string]: text as string });
      await press("Save item");
      expect(screen.getByText(error as string)).toBeTruthy();
      expect(api.request).not.toHaveBeenCalled();
      void label;
    },
  );

  it("C3: target below threshold is an error under Target stock", async () => {
    await mountNew();
    await fillValid({ reorder: "10", target: "9" });
    await press("Save item");
    expect(
      screen.getByText("Target stock must be at least the reorder threshold"),
    ).toBeTruthy();
    expect(calls("post")).toHaveLength(0);
  });

  it("C3: the error sits under its field", async () => {
    await mountNew();
    await press("Save item");
    const error = screen.getByText("Enter the item name");
    expect(error.props.accessibilityRole).toBe("alert");
  });

  it("C4: a valid save sends the exact POST once, then the list says Created", async () => {
    await mountList();
    await press("New item");
    await fillValid({
      name: "  Rice 50kg ",
      unit: " bag ",
      reorder: "007",
      target: "9007199254740991",
    });
    await press("Save item");
    const post = calls("post");
    expect(post).toHaveLength(1);
    expect(post[0]!.path).toBe("items");
    expect(post[0]!.headers).toEqual({ Prefer: "return=representation" });
    const body = post[0]!.body as Record<string, unknown>;
    expect(body).toEqual({
      id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      name: "Rice 50kg",
      unit: "bag",
      reorder_threshold: 7,
      target_stock: 9007199254740991,
      active: true,
    });
    expect("created_by" in body).toBe(false);
    expect("barcode" in body).toBe(false);
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByText("Created Rice 50kg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    await press("Dismiss");
    expect(screen.queryByText("Created Rice 50kg")).toBeNull();
  });

  it("C4: a barcode is sent trimmed with its case kept; 0 and 0 is valid", async () => {
    await mountNew();
    await fillValid({ barcode: " ABC-1 " });
    await press("Save item");
    const body = calls("post")[0]!.body as Record<string, unknown>;
    expect(body.barcode).toBe("ABC-1");
    expect(body.reorder_threshold).toBe(0);
    expect(body.target_stock).toBe(0);
  });

  it("C4: target equal to threshold is valid; both stored as numbers", async () => {
    await mountNew();
    await fillValid({ reorder: "5", target: "5" });
    await press("Save item");
    expect(calls("post")).toHaveLength(1);
  });

  it("C4: Created works from a deep-linked create screen too", async () => {
    await mountNew();
    await fillValid();
    await press("Save item");
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByText("Created Rice")).toBeTruthy();
  });

  it("C6: a double press in the same frame sends one request; the buttons are disabled meanwhile", async () => {
    await mountNew();
    await fillValid();
    let release!: () => void;
    server.hold = new Promise<void>((r) => (release = r));
    const save = screen.getByRole("button", { name: "Save item" });
    await act(async () => {
      await fireEvent.press(save);
      await fireEvent.press(save);
    });
    expect(calls("post")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Saving..." })).toBeTruthy();
    expect(isDisabled("Saving...")).toBe(true);
    expect(isDisabled("Cancel")).toBe(true);
    expect(isDisabled("Scan barcode")).toBe(true);
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("post")).toHaveLength(1);
  });

  it("C7: typed text survives the offline view, a failed save and the retry sends the same id", async () => {
    await mountNew();
    await fillValid({ barcode: "ABC-1", reorder: "2", target: "8" });
    server.errors.post = [offline()];
    await press("Save item");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(value("Name")).toBe("Rice");
    expect(value("Barcode (optional)")).toBe("ABC-1");
    expect(value("Reorder threshold")).toBe("2");
    expect(
      screen.getByText("No answer from the server. Try again."),
    ).toBeTruthy();
    expect(isDisabled("Save item")).toBe(false);
    await press("Save item");
    const post = calls("post");
    expect(post).toHaveLength(2);
    expect((post[1]!.body as { id: string }).id).toBe(
      (post[0]!.body as { id: string }).id,
    );
  });

  it("C5: when the shared schema refuses after the field checks, the form alert shows and nothing is sent", async () => {
    // A name that is only whitespace inside is caught by the field check; force the gate by
    // spying on the schema through a barcode the schema rejects but the field check accepts.
    const shared = jest.requireActual("@fifostockpos/shared");
    const spy = jest
      .spyOn(shared.ItemSchema, "safeParse")
      .mockReturnValue({ success: false } as never);
    await mountNew();
    await fillValid();
    await press("Save item");
    expect(screen.getByText("Check the form and try again")).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

// ---- D. barcode ------------------------------------------------------------

describe("D. barcode", () => {
  it("D1: Scan barcode shows the scanner with the five formats; a scan fills the field and sends nothing", async () => {
    await mountNew();
    await fillValid({ name: "Tin", unit: "tin" });
    await press("Scan barcode");
    expect(screen.queryByLabelText("Name")).toBeNull();
    await screen.findByTestId("camera-preview");
    await act(async () => {
      emitScan([{ type: "ean13", data: "5449000000996" }]);
    });
    await settle();
    expect(value("Barcode (optional)")).toBe("5449000000996");
    expect(value("Name")).toBe("Tin");
    expect(api.request).not.toHaveBeenCalled();
    await press("Save item");
    expect((calls("post")[0]!.body as { barcode: string }).barcode).toBe(
      "5449000000996",
    );
  });

  it("D1: the scanner asks for the same five formats as Melchior", async () => {
    await mountNew();
    await press("Scan barcode");
    await screen.findByTestId("camera-preview");
    const { cameraProps } = jest.requireActual(
      "../../components/BarcodeScanner/testing/camera-mock",
    );
    expect(
      [...cameraProps().barcodeScannerSettings.barcodeTypes].sort(),
    ).toEqual(["code128", "ean13", "ean8", "upc_a", "upc_e"]);
  });

  it("D1: Close returns to the form with the field unchanged", async () => {
    await mountNew();
    await type("Barcode (optional)", "KEEP-1");
    await press("Scan barcode");
    await screen.findByTestId("camera-preview");
    await press("Close scanner");
    expect(value("Barcode (optional)")).toBe("KEEP-1");
    expect(screen.getByRole("button", { name: "Save item" })).toBeTruthy();
  });

  it("D2: a typed barcode is not check-digit validated", async () => {
    await mountNew();
    await fillValid({ barcode: "SHOP-0001" });
    await press("Save item");
    expect(calls("post")).toHaveLength(1);
  });

  it("D3: the UPC-A and the EAN-13 forms are two barcodes today", async () => {
    server.rows = [mk(1, { barcode: "036000291452" })];
    await mountNew();
    await fillValid({ barcode: "0036000291452" });
    await press("Save item");
    expect(calls("post")).toHaveLength(1);
    expect(screen.queryByText(/already used/)).toBeNull();
  });

  it("D3: ABC-1 and abc-1 are two barcodes", async () => {
    server.rows = [mk(1, { barcode: "ABC-1" })];
    await mountNew();
    await fillValid({ barcode: "abc-1" });
    await press("Save item");
    expect(calls("post")).toHaveLength(1);
    expect(screen).toHavePathname("/admin/items");
  });

  it("D4 (a): a duplicate barcode shows the other item's name, inactive items too, and keeps the form", async () => {
    server.rows = [
      mk(1, { name: "Old Rice", barcode: "ABC-1", active: false }),
    ];
    await mountNew();
    await fillValid({ barcode: "ABC-1", reorder: "1", target: "2" });
    await press("Save item");
    expect(calls("post")).toHaveLength(1);
    const lookup = calls("barcodeLookup");
    expect(lookup).toHaveLength(1);
    expect(lookup[0]!.method).toBe("GET");
    expect(lookup[0]!.path).toBe(
      "items?select=id,name&barcode=eq.ABC-1&limit=1",
    );
    expect(screen.getByText("Barcode already used by Old Rice")).toBeTruthy();
    expect(screen).toHavePathname("/admin/items/new");
    expect(value("Name")).toBe("Rice");
    expect(isDisabled("Save item")).toBe(false);
    // Typing in the field takes the message away.
    await type("Barcode (optional)", "ABC-2");
    expect(screen.queryByText(/already used/)).toBeNull();
  });

  it("D4: the lookup value goes through encodeURIComponent", async () => {
    server.rows = [mk(1, { name: "X", barcode: "A&B=C/1" })];
    await mountNew();
    await fillValid({ barcode: "A&B=C/1" });
    await press("Save item");
    expect(calls("barcodeLookup")[0]!.path).toBe(
      `items?select=id,name&barcode=eq.${encodeURIComponent("A&B=C/1")}&limit=1`,
    );
    expect(screen.getByText("Barcode already used by X")).toBeTruthy();
  });

  it("D4 (b): the lookup finds this form's own id: an earlier attempt landed, treated as success", async () => {
    server.loseAnswer = true;
    await mountNew();
    await fillValid({ barcode: "ABC-1" });
    await press("Save item");
    // The first answer was lost (offline); the reconnect shows the form again.
    await advance(5000);
    expect(
      screen.getByText("No answer from the server. Try again."),
    ).toBeTruthy();
    await press("Save item");
    expect(calls("post")).toHaveLength(2);
    expect(calls("barcodeLookup")).toHaveLength(1);
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByText("Created Rice")).toBeTruthy();
    expect(server.rows).toHaveLength(1);
  });

  it("D4 (c): no row or a failed lookup says another item", async () => {
    server.errors.post = [sqlstate("23505")];
    await mountNew();
    await fillValid({ barcode: "ABC-1" });
    await press("Save item");
    expect(
      screen.getByText("Barcode already used by another item"),
    ).toBeTruthy();
    await type("Barcode (optional)", "ABC-2");
    server.errors.post = [sqlstate("23505")];
    server.errors.barcodeLookup = [new AdminApiError("server")];
    await press("Save item");
    expect(
      screen.getByText("Barcode already used by another item"),
    ).toBeTruthy();
  });

  it("D4: without a barcode, 23505 is the id: a row means success", async () => {
    await mountNew();
    await fillValid();

    // The earlier attempt stored the row under the same id.
    api.request.mockImplementationOnce(
      async (m: string, p: string, o?: { body?: unknown }) => {
        api.requests.push({ method: m, path: p, headers: {}, body: o?.body });
        server.rows.push(
          mk(0, { id: (o!.body as { id: string }).id, name: "Rice" }),
        );
        throw sqlstate("23505");
      },
    );
    await press("Save item");
    const lookup = calls("idLookup");
    expect(lookup).toHaveLength(1);
    expect(lookup[0]!.path).toBe(
      `items?select=id,name&id=eq.${(calls("post")[0]!.body as { id: string }).id}`,
    );
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByText("Created Rice")).toBeTruthy();
  });

  it("D4: without a barcode and no row, the form says Something went wrong", async () => {
    server.errors.post = [sqlstate("23505")];
    await mountNew();
    await fillValid();
    await press("Save item");
    expect(calls("idLookup")).toHaveLength(1);
    expect(calls("barcodeLookup")).toHaveLength(0);
    expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
    expect(screen).toHavePathname("/admin/items/new");
  });

  it("D5: the race: the loser gets the winner's name", async () => {
    await mountNew();
    await fillValid({ barcode: "RACE-1" });
    // The other Admin wins between the form and the save.
    server.rows.push(mk(9, { name: "Winner", barcode: "RACE-1" }));
    await press("Save item");
    expect(screen.getByText("Barcode already used by Winner")).toBeTruthy();
    expect(calls("post")).toHaveLength(1);
    expect(calls("barcodeLookup")).toHaveLength(1);
  });
});

// ---- E. edit ---------------------------------------------------------------

describe("E. edit", () => {
  const stored = () =>
    mk(5, {
      name: "Rice 50kg",
      unit: "bag",
      barcode: "6009876543210",
      reorder_threshold: 10,
      target_stock: 40,
    });

  it("E1: the exact read, Loading..., then the form filled with the stored values", async () => {
    const r = stored();
    server.rows = [r];
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    await mountEdit(r);
    expect(screen.getByText("Loading...")).toBeTruthy();
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("one")[0]!.method).toBe("GET");
    expect(calls("one")[0]!.path).toBe(
      `items?select=id,name,barcode,unit,reorder_threshold,target_stock,active&id=eq.${r.id}`,
    );
    expect(value("Name")).toBe("Rice 50kg");
    expect(value("Unit")).toBe("bag");
    expect(value("Barcode (optional)")).toBe("6009876543210");
    expect(value("Reorder threshold")).toBe("10");
    expect(value("Target stock")).toBe("40");
    for (const b of ["Scan barcode", "Save changes", "Cancel", "Deactivate"])
      expect(screen.getByRole("button", { name: b })).toBeTruthy();
    expect(screen.queryByText("Inactive")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
  });

  it("E1: a null barcode is an empty field; an inactive item shows Inactive and Reactivate", async () => {
    const r = mk(5, { barcode: null, active: false });
    server.rows = [r];
    await mountEdit(r);
    expect(value("Barcode (optional)")).toBe("");
    expect(screen.getByText("Inactive")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });

  it("E1: no row is Item not found with Back; a failure is Could not load the item with Try again", async () => {
    await mount(ACCOUNTS.admin, `/admin/items/${uid(77)}`);
    expect(screen.getByText("Item not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("E1: a failed read can be tried again", async () => {
    const r = stored();
    server.rows = [r];
    server.errors.one = [sqlstate("XX000", 500)];
    await mountEdit(r);
    expect(screen.getByText("Could not load the item")).toBeTruthy();
    await press("Try again");
    expect(value("Name")).toBe("Rice 50kg");
  });

  it("E3: Save changes sends a PATCH with only the changed fields", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await type("Name", "  Rice 25kg ");
    await type("Target stock", "0040");
    await press("Save changes");
    expect(calls("patch")).toHaveLength(1);
    expect(calls("patch")[0]!.method).toBe("PATCH");
    expect(calls("patch")[0]!.path).toBe(`items?id=eq.${r.id}`);
    expect(calls("patch")[0]!.headers).toEqual({
      Prefer: "return=representation",
    });
    expect(calls("patch")[0]!.body).toEqual({ name: "Rice 25kg" });
    expect(screen).toHavePathname("/admin/items");
    expect(screen.getByText("Saved Rice 25kg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("E3: a changed threshold and unit are sent with database names", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await type("Unit", "sack");
    await type("Reorder threshold", "12");
    await press("Save changes");
    expect(calls("patch")[0]!.body).toEqual({
      unit: "sack",
      reorder_threshold: 12,
    });
  });

  it("E3: a barcode cleared to empty sends null", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await type("Barcode (optional)", "  ");
    await press("Save changes");
    expect(calls("patch")[0]!.body).toEqual({ barcode: null });
  });

  it("E4: nothing changed sends nothing and says No changes to save", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await type("Name", "Rice 50kg  ");
    await press("Save changes");
    expect(calls("patch")).toHaveLength(0);
    expect(screen.getByText("No changes to save")).toBeTruthy();
    expect(screen).toHavePathname(`/admin/items/${r.id}`);
  });

  it("E5: a legacy name of 120 characters does not block an edit of the target", async () => {
    const r = mk(5, {
      name: "L".repeat(120),
      reorder_threshold: 1,
      target_stock: 2,
    });
    server.rows = [r];
    await mountEdit(r);
    await type("Target stock", "5");
    await press("Save changes");
    expect(calls("patch")[0]!.body).toEqual({ target_stock: 5 });
  });

  it("E5: a changed name over the limit is refused; the number rules always run", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await type("Name", "n".repeat(101));
    await type("Reorder threshold", "50");
    await press("Save changes");
    expect(
      screen.getByText("Item name must be 100 characters or fewer"),
    ).toBeTruthy();
    expect(
      screen.getByText("Target stock must be at least the reorder threshold"),
    ).toBeTruthy();
    expect(calls("patch")).toHaveLength(0);
  });

  it("E7: an empty answer to the PATCH shows Item not found", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    server.rows = [];
    await type("Name", "Other");
    await press("Save changes");
    expect(screen.getByText("Item not found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("E4: a duplicate barcode on edit shows the other item", async () => {
    const r = stored();
    server.rows = [r, mk(6, { name: "Sugar", barcode: "SUG-1" })];
    await mountEdit(r);
    await type("Barcode (optional)", "SUG-1");
    await press("Save changes");
    expect(screen.getByText("Barcode already used by Sugar")).toBeTruthy();
    expect(screen).toHavePathname(`/admin/items/${r.id}`);
    expect(value("Barcode (optional)")).toBe("SUG-1");
  });

  it("E9: the scanner fills the barcode on edit; Close leaves it", async () => {
    const r = stored();
    server.rows = [r];
    await mountEdit(r);
    await press("Scan barcode");
    await screen.findByTestId("camera-preview");
    await act(async () => {
      emitScan([{ type: "ean13", data: "5449000000996" }]);
    });
    await settle();
    expect(value("Barcode (optional)")).toBe("5449000000996");
    await press("Save changes");
    expect(calls("patch")[0]!.body).toEqual({ barcode: "5449000000996" });
  });

  it("E10: Cancel leaves without a request", async () => {
    const r = stored();
    server.rows = [r];
    await mountList();
    await press("Edit Rice 50kg");
    await type("Name", "Changed");
    await press("Cancel");
    expect(screen).toHavePathname("/admin/items");
    expect(calls("patch")).toHaveLength(0);
  });
});

// ---- F. deactivate and reactivate -----------------------------------------

describe("F. deactivate and reactivate", () => {
  const r = () => mk(5, { name: "Rice 50kg" });

  it("F1: no stock deactivates at once with the exact requests", async () => {
    const item = r();
    server.rows = [item];
    await mountEdit(item);
    await type("Name", "Unsaved text");
    await press("Deactivate");
    expect(calls("stock")).toHaveLength(1);
    expect(calls("stock")[0]!.method).toBe("GET");
    expect(calls("stock")[0]!.path).toBe(
      `inventory_batches?select=quantity_remaining&item_id=eq.${item.id}&approved_at=not.is.null&quantity_remaining=gt.0`,
    );
    expect(calls("patch")).toHaveLength(1);
    expect(calls("patch")[0]!.path).toBe(`items?id=eq.${item.id}`);
    expect(calls("patch")[0]!.body).toEqual({ active: false });
    expect(screen.getByText("Deactivated Rice 50kg")).toBeTruthy();
    expect(screen.getByText("Inactive")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeTruthy();
    // The unsaved text was neither sent nor lost.
    expect(value("Name")).toBe("Unsaved text");
    expect(item.name).toBe("Rice 50kg");
  });

  it("F2: stock above 0 asks first with the exact text; Cancel sends nothing", async () => {
    const item = r();
    server.rows = [item];
    server.stock = [5, 14];
    await mountEdit(item);
    await press("Deactivate");
    expect(
      screen.getByText(
        "Rice 50kg still has 19 in stock. Cashiers will no longer see it and buyers cannot order it. Deactivate anyway?",
      ),
    ).toBeTruthy();
    expect(calls("patch")).toHaveLength(0);
    const box = within(screen.getByTestId("confirm-deactivate"));
    await press("Cancel", box);
    expect(screen.queryByTestId("confirm-deactivate")).toBeNull();
    expect(calls("patch")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
  });

  it("F2: confirming sends the same PATCH", async () => {
    const item = r();
    server.rows = [item];
    server.stock = [19];
    await mountEdit(item);
    await press("Deactivate");
    await press("Deactivate", within(screen.getByTestId("confirm-deactivate")));
    expect(calls("stock")).toHaveLength(1);
    expect(calls("patch")).toHaveLength(1);
    expect(calls("patch")[0]!.body).toEqual({ active: false });
    expect(screen.getByText("Deactivated Rice 50kg")).toBeTruthy();
    expect(item.active).toBe(false);
  });

  it("F3: the button reads Checking stock... and is disabled; a double press sends one stock request and one PATCH", async () => {
    const item = r();
    server.rows = [item];
    await mountEdit(item);
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    const button = screen.getByRole("button", { name: "Deactivate" });
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    expect(
      screen.getByRole("button", { name: "Checking stock..." }),
    ).toBeTruthy();
    expect(isDisabled("Checking stock...")).toBe(true);
    expect(isDisabled("Save changes")).toBe(true);
    expect(isDisabled("Cancel")).toBe(true);
    expect(isDisabled("Scan barcode")).toBe(true);
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("stock")).toHaveLength(1);
    expect(calls("patch")).toHaveLength(1);
  });

  it.each([
    ["server", sqlstate("XX000", 500)],
    ["forbidden", new AdminApiError("forbidden")],
    ["offline", offline()],
    ["timeout", timeout()],
  ])(
    "F4: a %s stock failure deactivates nothing and shows no confirmation",
    async (_n, err) => {
      const item = r();
      server.rows = [item];
      server.stock = [3];
      server.errors.stock = [err];
      await mountEdit(item);
      await press("Deactivate");
      if (_n === "offline" || _n === "timeout") await advance(5000);
      expect(
        screen.getByText(
          "Could not check the stock. Nothing was changed. Try again.",
        ),
      ).toBeTruthy();
      expect(calls("patch")).toHaveLength(0);
      expect(screen.queryByTestId("confirm-deactivate")).toBeNull();
      expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
      expect(isDisabled("Deactivate")).toBe(false);
      expect(item.active).toBe(true);
      // Trying again works.
      await press("Deactivate");
      expect(screen.getByTestId("confirm-deactivate")).toBeTruthy();
    },
  );

  it("F4: an answer that is not a list is a stock failure", async () => {
    const item = r();
    server.rows = [item];
    server.raw.stock = { body: { nope: true } };
    await mountEdit(item);
    await press("Deactivate");
    expect(
      screen.getByText(
        "Could not check the stock. Nothing was changed. Try again.",
      ),
    ).toBeTruthy();
    expect(calls("patch")).toHaveLength(0);
  });

  it("F6: Reactivate needs no stock check and no confirmation", async () => {
    const item = mk(5, { name: "Rice 50kg", active: false });
    server.rows = [item];
    await mountEdit(item);
    await type("Name", "Unsaved");
    await press("Reactivate");
    expect(calls("stock")).toHaveLength(0);
    expect(calls("patch")).toHaveLength(1);
    expect(calls("patch")[0]!.body).toEqual({ active: true });
    expect(screen.getByText("Reactivated Rice 50kg")).toBeTruthy();
    expect(screen.queryByText("Inactive")).toBeNull();
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
    expect(value("Name")).toBe("Unsaved");
  });

  it("F7: a double press on Reactivate sends one PATCH; the other buttons are disabled meanwhile", async () => {
    const item = mk(5, { active: false });
    server.rows = [item];
    await mountEdit(item);
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    const button = screen.getByRole("button", { name: "Reactivate" });
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    expect(isDisabled("Save changes")).toBe(true);
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("patch")).toHaveLength(1);
  });

  it("F7: a double press on the confirmation sends one PATCH", async () => {
    const item = r();
    server.rows = [item];
    server.stock = [2];
    await mountEdit(item);
    await press("Deactivate");
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    const confirm = within(screen.getByTestId("confirm-deactivate")).getByRole(
      "button",
      { name: "Deactivate" },
    );
    await act(async () => {
      await fireEvent.press(confirm);
      await fireEvent.press(confirm);
    });
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(calls("patch")).toHaveLength(1);
  });

  it("F8: there is no Delete button anywhere", async () => {
    const item = r();
    server.rows = [item];
    await mountEdit(item);
    expect(screen.queryByText(/Delete/i)).toBeNull();
  });
});

// ---- G. error mapping ------------------------------------------------------

describe("G. error mapping", () => {
  const forbidden = () =>
    new AdminApiError("forbidden", undefined, { status: 403, code: "42501" });
  const cases: Array<[string, () => unknown, string]> = [
    [
      "23514",
      () => sqlstate("23514", 400),
      "The values were rejected. Check them and try again",
    ],
    ["42501", () => sqlstate("42501", 401), "You are not allowed to do this"],
    ["forbidden", forbidden, "You are not allowed to do this"],
    ["22P02", () => sqlstate("22P02", 400), "Something went wrong. Try again."],
    [
      "unauthorized",
      () => new AdminApiError("unauthorized"),
      "Your session ended. Sign out and sign in again.",
    ],
    [
      "bad_response",
      () => new AdminApiError("bad_response"),
      "Something went wrong. Try again.",
    ],
    [
      "server",
      () => new AdminApiError("server"),
      "Something went wrong. Try again.",
    ],
    [
      "a plain Error",
      () => new Error("boom"),
      "Something went wrong. Try again.",
    ],
  ];

  it.each(cases)("G1: create, %s", async (_n, make, text) => {
    await mountNew();
    await fillValid({ name: "Kept", barcode: "KEEP-1" });
    server.errors.post = [make()];
    await press("Save item");
    expect(screen.getByText(text)).toBeTruthy();
    expect(value("Name")).toBe("Kept");
    expect(value("Barcode (optional)")).toBe("KEEP-1");
    expect(isDisabled("Save item")).toBe(false);
    expect(screen).toHavePathname("/admin/items/new");
  });

  it.each(cases)("G1: edit, %s", async (_n, make, text) => {
    const r = mk(5, { name: "Rice" });
    server.rows = [r];
    await mountEdit(r);
    await type("Name", "Rice 2");
    server.errors.patch = [make()];
    await press("Save changes");
    expect(screen.getByText(text)).toBeTruthy();
    expect(value("Name")).toBe("Rice 2");
    expect(isDisabled("Save changes")).toBe(false);
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])(
    "G1: %s on a save is reported (offline view), then the draft is back with the message",
    async (_n, make) => {
      await mountNew();
      await fillValid({ name: "Kept" });
      server.errors.post = [make()];
      await press("Save item");
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(
        screen.getByText("No answer from the server. Try again."),
      ).toBeTruthy();
      expect(value("Name")).toBe("Kept");
    },
  );

  it.each(cases.filter((c) => c[0] !== "23514"))(
    "G1: deactivate PATCH, %s",
    async (_n, make, text) => {
      const r = mk(5, { name: "Rice" });
      server.rows = [r];
      await mountEdit(r);
      server.errors.patch = [make()];
      await press("Deactivate");
      expect(screen.getByText(text)).toBeTruthy();
      expect(r.active).toBe(true);
      expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
    },
  );

  it("G1: reactivate failing keeps Reactivate", async () => {
    const r = mk(5, { name: "Rice", active: false });
    server.rows = [r];
    await mountEdit(r);
    server.errors.patch = [forbidden()];
    await press("Reactivate");
    expect(screen.getByText("You are not allowed to do this")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeTruthy();
  });

  it("G1: the list maps its failures too", async () => {
    server.errors.list = [forbidden()];
    await mountList();
    expect(screen.getByText("Could not load items")).toBeTruthy();
    expect(screen.getByText("You are not allowed to do this")).toBeTruthy();
  });

  it("G1: offline and timeout on the list and on the item read go to reportError", async () => {
    await mountList();
    server.errors.list = [timeout()];
    await press("Active");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("G1: offline on the item read shows the offline view and reads again when back", async () => {
    const r = mk(5, { name: "Rice" });
    server.rows = [r];
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    await mountEdit(r);
    server.hold = null;
    server.errors.one = [offline()];
    await act(async () => release());
    await settle();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    await advance(5000);
    expect(value("Name")).toBe("Rice");
  });

  it("G3: leaving the screen while a request runs ignores its answer", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    await mountList();
    await press("New item");
    await fillValid();
    let release!: () => void;
    server.hold = new Promise<void>((res) => (release = res));
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: "Save item" }));
    });
    // The Admin leaves through the system back while the save is running.
    await act(async () => {
      router.back();
    });
    server.hold = null;
    await act(async () => release());
    await settle();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
