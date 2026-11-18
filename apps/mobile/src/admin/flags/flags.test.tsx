import { router } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState } from "react-native";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import { ACCOUNTS, makeEnv, seedStore } from "../../auth/testing/harness";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { FLAG_NOTE_MAX, FLAGS_POLL_MS } from "../constants";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";

// ---- fake server -----------------------------------------------------------

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN_ID = "3f9a1c2e-1111-4222-8333-444455556666";

type Row = Record<string, unknown> & { id: string };

/** Newer `n` means a later `created_at`. */
const flag = (
  n: number,
  type: string,
  details: unknown,
  o: Row | object = {},
) =>
  ({
    id: uid(n),
    type,
    reference_type: "x",
    reference_id: uid(1000 + n),
    details,
    status: "open",
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
    created_at: new Date(Date.UTC(2026, 10, 16, 10, 0, 0) + n * 60_000)
      .toISOString()
      .replace(".000Z", "+00:00"),
    ...o,
  }) as Row;

const oversell = (n: number, o: object = {}) =>
  flag(n, "oversell", { missing_quantity: 3 }, o);
const resolved = (n: number, note: string, at: number, o: object = {}) =>
  oversell(n, {
    status: "resolved",
    resolved_by: ADMIN_ID,
    resolved_at: new Date(Date.UTC(2026, 10, 16, 12, 0, 0) + at * 60_000)
      .toISOString()
      .replace(".000Z", "+00:00"),
    resolution_note: note,
    ...o,
  });

interface Server {
  flags: Row[];
  /** table name to rows, for the record reads. */
  records: Record<string, unknown[]>;
  recordError: AdminApiError | null;
  listError: AdminApiError | null;
  flagError: AdminApiError | null;
  rpc: Array<AdminApiError | undefined>;
  holdRpc: Promise<void> | null;
  holdList: Promise<void> | null;
  /** Rows the server holds back from the list (added later by the test). */
  clock: number;
}

const response = (status: number, body: unknown): AdminResponse => ({
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

const param = (path: string, name: string) =>
  new RegExp(`[?&]${name}=([^&]*)`).exec(path)?.[1];

function serve(api: FakeAdminApi): Server {
  const server: Server = {
    flags: [],
    records: {},
    recordError: null,
    listError: null,
    flagError: null,
    rpc: [],
    holdRpc: null,
    holdList: null,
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
      if (path.startsWith("rpc/resolve_flag")) {
        if (server.holdRpc) await server.holdRpc;
        const err = server.rpc.shift();
        if (err) throw err;
        const body = opts.body as { flag_id: string; note: string };
        const hit = server.flags.find((f) => f.id === body.flag_id);
        if (hit) {
          server.clock += 1;
          Object.assign(hit, {
            status: "resolved",
            resolved_by: ADMIN_ID,
            resolved_at: new Date(
              Date.UTC(2026, 10, 17, 0, 0, 0) + server.clock * 60_000,
            ).toISOString(),
            resolution_note: body.note,
          });
        }
        return response(204, null);
      }
      if (path.startsWith("flags?")) {
        const id = param(path, "id");
        if (id !== undefined) {
          if (server.flagError) throw server.flagError;
          return response(
            200,
            server.flags.filter((f) => `eq.${f.id}` === id),
          );
        }
        if (server.holdList) await server.holdList;
        if (server.listError) throw server.listError;
        const status = param(path, "status")!.replace("eq.", "");
        const type = param(path, "type")?.replace("eq.", "");
        const limit = Number(param(path, "limit"));
        const offset = Number(param(path, "offset"));
        const key = status === "open" ? "created_at" : "resolved_at";
        const rows = server.flags
          .filter((f) => f.status === status && (!type || f.type === type))
          .sort((a, b) =>
            String(b[key]) < String(a[key])
              ? -1
              : String(b[key]) > String(a[key])
                ? 1
                : b.id < a.id
                  ? -1
                  : 1,
          );
        return response(200, rows.slice(offset, offset + limit));
      }
      const table = path.split("?")[0]!;
      if (table in server.records || server.recordError) {
        if (server.recordError) throw server.recordError;
        return response(200, server.records[table]);
      }
      throw new AdminApiError("server");
    },
  );
  return server;
}

// ---- harness ---------------------------------------------------------------

const handlers: Array<(state: string) => void> = [];
let api: FakeAdminApi;
let server: Server;
const offline = () => new AdminApiError("offline");
const timeout = () => new AdminApiError("timeout");
const sqlstate = (code: string) =>
  new AdminApiError("server", undefined, { status: 500, code });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-16T14:05:09Z"));
  api = makeFakeAdminApi({ pending: 0, flags: 2 });
  server = serve(api);
  setAdminApiForTests(api);
  jest.spyOn(AppState, "addEventListener").mockImplementation((_t, h) => {
    const handler = h as (state: string) => void;
    handlers.push(handler);
    return {
      remove: () => {
        const i = handlers.indexOf(handler);
        if (i >= 0) handlers.splice(i, 1);
      },
    };
  });
});

afterEach(() => {
  handlers.splice(0);
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const appState = (s: string) =>
  act(async () => {
    handlers.slice().forEach((h) => h(s));
  });
const settle = async () => {
  for (let i = 0; i < 3; i++) await advance(0);
};

async function mount(url = "/admin/flags") {
  const env = makeEnv();
  seedStore(env.store, ACCOUNTS.admin);
  env.client.profileOverride = ACCOUNTS.admin.profile;
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", { initialUrl: url });
  await settle();
  return { env, view };
}

const card = (n: number) => screen.getByTestId(`flag-${uid(n)}`);
const cards = () =>
  screen.queryAllByTestId(/^flag-0/).map((c) => c.props.testID as string);
const press = async (
  name: string,
  scope: Pick<typeof screen, "getByRole"> = screen,
) => {
  await act(async () => {
    fireEvent.press(scope.getByRole("button", { name }));
  });
  await settle();
};
const listCalls = () =>
  api.requests.filter(
    (r) => r.path.startsWith("flags?") && !r.path.includes("&id=eq."),
  ).length;
const rpcCalls = () => api.requests.filter((r) => r.path.startsWith("rpc/"));
const type = async (text: string) => {
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText("Resolution note"), text);
  });
};
const noteField = () => screen.getByLabelText("Resolution note");
const tab = (name: string, selected: boolean) =>
  screen.getByRole("tab", { name, selected });
const choose = async (name: string) => {
  await act(async () => {
    fireEvent.press(screen.getByRole("radio", { name }));
  });
  await settle();
};
const history = async () => {
  await act(async () => {
    fireEvent.press(screen.getByRole("tab", { name: "History" }));
  });
  await settle();
};
const resolveFlow = async (n: number, note: string) => {
  await press("Resolve", within(card(n)));
  await type(note);
  await press("Confirm");
};

// ---- list and summary ------------------------------------------------------

describe("list and summary", () => {
  it("two views, Open by default, switched by a control", async () => {
    server.flags = [oversell(1)];
    await mount();
    expect(screen.getByRole("header", { name: "Flags" })).toBeTruthy();
    expect(tab("Open", true)).toBeTruthy();
    expect(tab("History", false)).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Open", selected: true }),
    ).toBeTruthy();
    await history();
    expect(tab("History", true)).toBeTruthy();
    expect(tab("Open", false)).toBeTruthy();
  });

  it("Open: status open only, newest first, with type, time, summary and View record", async () => {
    server.flags = [
      oversell(1),
      flag(3, "refund", {
        quantity: 2,
        refund_method: "cash",
        unreturned_quantity: 1,
      }),
      oversell(2),
      resolved(9, "done", 1),
    ];
    await mount();
    expect(cards()).toEqual([3, 2, 1].map((n) => `flag-${uid(n)}`));
    const c = within(card(3));
    expect(c.getByText("Refund")).toBeTruthy();
    expect(c.getByText("Status: Open")).toBeTruthy();
    expect(c.getByText("Raised 16 Nov 2026, 10:03")).toBeTruthy();
    expect(
      c.getByText("Refunded 2 by cash, 1 not returned to stock"),
    ).toBeTruthy();
    expect(c.getByRole("link", { name: "View record" })).toBeTruthy();
    expect(api.requests[0]!.path).toContain(
      "&status=eq.open&order=created_at.desc,id.desc&limit=20&offset=0",
    );
  });

  it("each type shows its label and summary", async () => {
    server.flags = [
      flag(1, "price_variance", {
        charged_unit_price: 1200,
        allocations: [{ unit_price_expected: 1000 }],
      }),
      oversell(2),
      flag(3, "refund", {
        quantity: 1,
        refund_method: "card",
        unreturned_quantity: 0,
      }),
      flag(4, "cash_variance", {
        expected_cash: 5000,
        counted_cash: 4500,
        cash_variance: -500,
      }),
      flag(5, "photo_suspect", {
        reasons: ["duplicate_hash", "time_gap"],
        gap_seconds: -30,
      }),
    ];
    await mount();
    const t = (n: number, label: string, summary: string) => {
      expect(within(card(n)).getByText(label)).toBeTruthy();
      expect(within(card(n)).getByText(summary)).toBeTruthy();
    };
    t(1, "Price variance", "Charged GHS 12.00, batch price GHS 10.00");
    t(2, "Oversell", "Sold 3 more than in stock");
    t(3, "Refund", "Refunded 1 by card");
    t(
      4,
      "Cash variance",
      "Expected GHS 50.00, counted GHS 45.00, variance GHS 5.00 short",
    );
    t(
      5,
      "Photo suspect",
      "Same photo as an earlier submission; Photo time is in the future",
    );
  });

  it("malformed details and an unknown reason still show the row", async () => {
    server.flags = [
      flag(1, "oversell", {}),
      flag(2, "price_variance", null),
      flag(3, "photo_suspect", { reasons: ["duplicate_hash", "mystery"] }),
    ];
    await mount();
    expect(within(card(1)).getByText("Oversell")).toBeTruthy();
    expect(within(card(1)).getByText("Details unavailable")).toBeTruthy();
    expect(within(card(2)).getByText("Price variance")).toBeTruthy();
    expect(
      within(card(3)).getByText(
        "Same photo as an earlier submission; Details unavailable",
      ),
    ).toBeTruthy();
  });
});

// ---- filter ----------------------------------------------------------------

describe("filter", () => {
  it("has All (default) and the five types, the selected one marked, and applies to both views", async () => {
    server.flags = [
      oversell(1),
      flag(2, "refund", { quantity: 1, refund_method: "cash" }),
      resolved(3, "ok", 1),
      resolved(4, "fine", 2, {
        type: "refund",
        details: { quantity: 1, refund_method: "cash" },
      }),
    ];
    await mount();
    for (const name of [
      "All",
      "Refund",
      "Price variance",
      "Cash variance",
      "Oversell",
      "Photo suspect",
    ])
      expect(screen.getByRole("radio", { name })).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "All", checked: true }),
    ).toBeTruthy();
    expect(screen.getByText("✓ All")).toBeTruthy();
    await choose("Refund");
    expect(
      screen.getByRole("radio", { name: "Refund", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "All", checked: false }),
    ).toBeTruthy();
    expect(cards()).toEqual([`flag-${uid(2)}`]);
    expect(api.requests.at(-1)!.path).toContain("&type=eq.refund");
    await history();
    expect(cards()).toEqual([`flag-${uid(4)}`]);
    expect(
      screen.getByRole("radio", { name: "Refund", checked: true }),
    ).toBeTruthy();
  });

  it("no match shows the empty text of the view", async () => {
    server.flags = [oversell(1), resolved(2, "ok", 1)];
    await mount();
    await choose("Cash variance");
    expect(screen.getByText("No open flags of this type")).toBeTruthy();
    await history();
    expect(screen.getByText("No resolved flags of this type")).toBeTruthy();
  });
});

// ---- history ---------------------------------------------------------------

describe("history", () => {
  it("lists resolved flags, newest resolved_at first, with who, when and the full note", async () => {
    const long = "x".repeat(300);
    server.flags = [
      oversell(1),
      resolved(2, "first", 5),
      resolved(3, long, 30),
      resolved(4, "middle", 10),
    ];
    await mount();
    await history();
    expect(cards()).toEqual([3, 4, 2].map((n) => `flag-${uid(n)}`));
    const c = within(card(3));
    expect(c.getByText("Oversell")).toBeTruthy();
    expect(c.getByText("Status: Resolved")).toBeTruthy();
    expect(c.getByText("Sold 3 more than in stock")).toBeTruthy();
    expect(c.getByText("Resolved by Admin 3f9a1c2e")).toBeTruthy();
    expect(c.getByText("Resolved 16 Nov 2026, 12:30")).toBeTruthy();
    expect(c.getByText(`Note: ${long}`)).toBeTruthy();
    expect(c.getByRole("link", { name: "View record" })).toBeTruthy();
    expect(c.queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(api.requests.at(-1)!.path).toContain(
      "order=resolved_at.desc,id.desc",
    );
  });

  it("empty states", async () => {
    await mount();
    expect(screen.getByText("No open flags")).toBeTruthy();
    await history();
    expect(screen.getByText("No resolved flags yet")).toBeTruthy();
  });
});

// ---- states ----------------------------------------------------------------

describe("states", () => {
  it("a loading indicator on the first load", async () => {
    let release!: () => void;
    server.holdList = new Promise<void>((r) => (release = r));
    await mount();
    expect(screen.getByText("Loading flags...")).toBeTruthy();
    server.holdList = null;
    release();
    await settle();
    expect(screen.queryByText("Loading flags...")).toBeNull();
  });

  it("a failed load shows an error and Retry loads again", async () => {
    server.listError = new AdminApiError("server");
    await mount();
    expect(screen.getByText("Could not load flags")).toBeTruthy();
    server.listError = null;
    server.flags = [oversell(1)];
    await press("Retry");
    expect(screen.queryByText("Could not load flags")).toBeNull();
    expect(card(1)).toBeTruthy();
  });

  it("offline shows the message instead of the screen, and the screen returns", async () => {
    server.flags = [oversell(1)];
    await mount();
    server.listError = offline();
    await advance(FLAGS_POLL_MS);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByTestId(`flag-${uid(1)}`)).toBeNull();
    server.listError = null;
    api.flags = 1;
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(card(1)).toBeTruthy();
  });
});

// ---- freshness -------------------------------------------------------------

describe("freshness", () => {
  it("polls every FLAGS_POLL_MS: a new flag appears and a resolved one drops", async () => {
    server.flags = [oversell(1), oversell(2)];
    await mount();
    expect(listCalls()).toBe(1);
    server.flags.push(oversell(3));
    await advance(FLAGS_POLL_MS - 1);
    expect(screen.queryByTestId(`flag-${uid(3)}`)).toBeNull();
    await advance(1);
    expect(card(3)).toBeTruthy();
    Object.assign(server.flags[0]!, resolved(1, "elsewhere", 1));
    await advance(FLAGS_POLL_MS);
    expect(screen.queryByTestId(`flag-${uid(1)}`)).toBeNull();
    expect(listCalls()).toBe(3);
  });

  it("no poll while unfocused or in the background; one at once on return", async () => {
    server.flags = [oversell(1)];
    await mount();
    await act(async () => router.push("/admin/items"));
    await settle();
    const before = listCalls();
    await advance(60_000);
    expect(listCalls()).toBe(before);
    await act(async () => router.back());
    await settle();
    expect(listCalls()).toBe(before + 1);
    await appState("background");
    await advance(60_000);
    expect(listCalls()).toBe(before + 1);
    await appState("active");
    await settle();
    expect(listCalls()).toBe(before + 2);
  });

  it("pull-to-refresh reloads at once", async () => {
    server.flags = [oversell(1)];
    await mount();
    server.flags.push(oversell(2));
    const { refreshControl } = screen.getByTestId("admin-scroll").props;
    await act(async () => {
      refreshControl.props.onRefresh();
    });
    await settle();
    expect(card(2)).toBeTruthy();
  });

  it("Load more: 20 rows per page, shown only for a full page, never a duplicate", async () => {
    server.flags = Array.from({ length: 25 }, (_, i) => oversell(i + 1));
    await mount();
    expect(cards()).toHaveLength(20);
    // A flag raised meanwhile shifts the pages: one row would repeat.
    server.flags.push(oversell(30));
    await press("Load more");
    const ids = cards();
    expect(ids).toHaveLength(new Set(ids).size);
    expect(ids).toHaveLength(25);
    expect(api.requests.at(-1)!.path).toContain("limit=20&offset=20");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("no Load more below a full page; History pages too", async () => {
    server.flags = [
      ...Array.from({ length: 3 }, (_, i) => oversell(i + 1)),
      ...Array.from({ length: 21 }, (_, i) => resolved(i + 10, "n", i)),
    ];
    await mount();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    await history();
    expect(cards()).toHaveLength(20);
    await press("Load more");
    expect(cards()).toHaveLength(21);
  });

  it("the Flags badge on the Admin home shows the open count", async () => {
    server.flags = [oversell(1)];
    await mount("/admin");
    expect(
      screen.getByRole("link", { name: /^Flags, 2 open flags?/ }),
    ).toBeTruthy();
  });
});

// ---- resolve ---------------------------------------------------------------

describe("resolve", () => {
  it("opens a note field; Confirm is disabled with a hint while the note is blank", async () => {
    server.flags = [oversell(1)];
    await mount();
    await press("Resolve", within(card(1)));
    expect(screen.getByText("Enter a note to resolve this flag")).toBeTruthy();
    const confirm = () => screen.getByRole("button", { name: "Confirm" });
    expect(confirm().props.accessibilityState.disabled).toBe(true);
    await type("   \n ");
    expect(confirm().props.accessibilityState.disabled).toBe(true);
    await press("Confirm");
    expect(rpcCalls()).toHaveLength(0);
    await type("checked");
    expect(confirm().props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByText("Enter a note to resolve this flag")).toBeNull();
    expect(noteField().props.maxLength).toBe(FLAG_NOTE_MAX);
    expect(FLAG_NOTE_MAX).toBe(500);
  });

  it("calls resolve_flag with the note as typed, moves the flag to the top of History, says so, and refreshes the badge", async () => {
    server.flags = [oversell(1), oversell(2), resolved(3, "older", 1)];
    await mount();
    const countsBefore = api.count.mock.calls.length;
    api.flags = 1;
    await resolveFlow(1, "  looked into it  ");
    expect(rpcCalls()).toHaveLength(1);
    expect(rpcCalls()[0]).toMatchObject({
      method: "POST",
      path: "rpc/resolve_flag",
      body: { flag_id: uid(1), note: "  looked into it  " },
    });
    expect(screen.getByText("Flag resolved")).toBeTruthy();
    expect(screen.queryByTestId(`flag-${uid(1)}`)).toBeNull();
    expect(card(2)).toBeTruthy();
    expect(api.count.mock.calls.length).toBeGreaterThan(countsBefore);
    await history();
    expect(cards()[0]).toBe(`flag-${uid(1)}`);
    expect(within(card(1)).getByText("Note:   looked into it  ")).toBeTruthy();
    await press("Back");
    expect(
      screen.getByRole("link", { name: /^Flags, 1 open flag/ }),
    ).toBeTruthy();
  });

  it("shows a busy state, and a double tap sends one request", async () => {
    server.flags = [oversell(1)];
    await mount();
    let release!: () => void;
    server.holdRpc = new Promise((r) => (release = r));
    await press("Resolve", within(card(1)));
    await type("ok");
    const confirm = screen.getByRole("button", { name: "Confirm" });
    await act(async () => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
    });
    await settle();
    const busy = screen.getByRole("button", { name: "Resolving..." });
    expect(busy.props.accessibilityState.disabled).toBe(true);
    await act(async () => {
      fireEvent.press(busy);
    });
    server.holdRpc = null;
    await act(async () => release());
    await settle();
    expect(rpcCalls()).toHaveLength(1);
  });

  it("55000: another admin resolved it; the list refreshes and the flag is in History", async () => {
    server.flags = [oversell(1)];
    await mount();
    Object.assign(server.flags[0]!, resolved(1, "theirs", 3));
    server.rpc.push(sqlstate("55000"));
    await resolveFlow(1, "mine");
    expect(
      screen.getByText("Another admin already resolved this flag"),
    ).toBeTruthy();
    expect(screen.queryByTestId(`flag-${uid(1)}`)).toBeNull();
    await history();
    expect(within(card(1)).getByText("Note: theirs")).toBeTruthy();
  });

  it("P0002: the flag no longer exists; the list refreshes", async () => {
    server.flags = [oversell(1), oversell(2)];
    await mount();
    server.flags = [oversell(2)];
    server.rpc.push(sqlstate("P0002"));
    await resolveFlow(1, "mine");
    expect(screen.getByText("This flag no longer exists")).toBeTruthy();
    expect(screen.queryByTestId(`flag-${uid(1)}`)).toBeNull();
    expect(card(2)).toBeTruthy();
  });

  it("22023: the note field shows A note is required, and the note is kept", async () => {
    server.flags = [oversell(1)];
    await mount();
    server.rpc.push(sqlstate("22023"));
    await resolveFlow(1, "x");
    expect(screen.getByText("A note is required")).toBeTruthy();
    expect(noteField().props.value).toBe("x");
    expect(card(1)).toBeTruthy();
  });

  it("42501: access lost, no retry offered", async () => {
    server.flags = [oversell(1), oversell(2)];
    await mount();
    server.rpc.push(sqlstate("42501"));
    await resolveFlow(1, "mine");
    expect(
      screen.getByText("You no longer have access to resolve flags"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(card(1)).toBeTruthy();
    expect(rpcCalls()).toHaveLength(1);
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])(
    "%s during resolve: message shown, note kept, flag stays open, reported",
    async (_n, make) => {
      server.flags = [oversell(1)];
      await mount();
      server.rpc.push(make());
      await resolveFlow(1, "keep me");
      // The connection state turned offline: the form returns with the screen.
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      server.listError = null;
      await advance(5000);
      expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
      expect(
        screen.getByText("No answer from the server. Try again."),
      ).toBeTruthy();
      expect(noteField().props.value).toBe("keep me");
      expect(card(1)).toBeTruthy();
      expect(within(card(1)).getByText("Status: Open")).toBeTruthy();
    },
  );
});

// ---- record ----------------------------------------------------------------

describe("record screen", () => {
  const SALE = {
    id: uid(1001),
    quantity: 3,
    charged_unit_price: 1200,
    items: { name: "Tomato Paste" },
    sales: { device_time: "2026-11-16T09:30:00+00:00" },
  };

  it("View record opens /admin/flags/<id> titled by the type, with the summary", async () => {
    server.flags = [oversell(1)];
    server.records["sale_lines"] = [SALE];
    await mount();
    await act(async () => {
      fireEvent.press(
        within(card(1)).getByRole("link", { name: "View record" }),
      );
    });
    await settle();
    expect(screen).toHavePathname(`/admin/flags/${uid(1)}`);
    expect(screen.getByRole("header", { name: "Oversell" })).toBeTruthy();
    expect(screen.getByText("Sold 3 more than in stock")).toBeTruthy();
  });

  it.each([
    ["oversell", "sale_lines", SALE],
    ["price_variance", "sale_lines", SALE],
  ])("%s: the sale line", async (type, table, row) => {
    server.flags = [flag(1, type, { missing_quantity: 3 })];
    server.records[table] = [row];
    await mount(`/admin/flags/${uid(1)}`);
    for (const t of [
      "Item: Tomato Paste",
      "Quantity: 3",
      "Charged unit price: GHS 12.00",
      "Sold: 16 Nov 2026, 09:30",
    ])
      expect(screen.getByText(t)).toBeTruthy();
    expect(api.requests.some((r) => r.path.startsWith("sale_lines?"))).toBe(
      true,
    );
  });

  it("refund: the refund and its sale line", async () => {
    server.flags = [flag(1, "refund", { quantity: 1, refund_method: "cash" })];
    server.records["refunds"] = [
      {
        id: uid(1001),
        quantity: 1,
        refund_method: "mobile_money",
        reason: "Damaged tin",
        sale_lines: SALE,
      },
    ];
    await mount(`/admin/flags/${uid(1)}`);
    for (const t of [
      "Item: Tomato Paste",
      "Quantity refunded: 1",
      "Refund method: mobile money",
      "Reason: Damaged tin",
      "Quantity: 3",
      "Charged unit price: GHS 12.00",
      "Sold: 16 Nov 2026, 09:30",
    ])
      expect(screen.getByText(t)).toBeTruthy();
  });

  it("cash_variance: the shift", async () => {
    server.flags = [flag(1, "cash_variance", { cash_variance: 100 })];
    server.records["shifts"] = [
      {
        id: uid(1001),
        opened_at: "2026-11-16T08:00:00+00:00",
        closed_at: "2026-11-16T17:00:00+00:00",
        expected_cash: 10000,
        counted_cash: 9000,
        cash_variance: -1000,
        card_total: 2500,
        mobile_money_total: 1500,
      },
    ];
    await mount(`/admin/flags/${uid(1)}`);
    for (const t of [
      "Opened: 16 Nov 2026, 08:00",
      "Closed: 16 Nov 2026, 17:00",
      "Expected cash: GHS 100.00",
      "Counted cash: GHS 90.00",
      "Variance: GHS 10.00 short",
      "Card total: GHS 25.00",
      "Mobile money total: GHS 15.00",
    ])
      expect(screen.getByText(t)).toBeTruthy();
  });

  it("photo_suspect: the submission and its photo through a signed URL", async () => {
    server.flags = [flag(1, "photo_suspect", { reasons: ["duplicate_hash"] })];
    server.records["purchase_submissions"] = [
      {
        id: uid(1001),
        quantity: 12,
        unit_cost: 1250,
        status: "pending",
        photo_path: "buyer/sub.jpg",
        items: { name: "Tomato Paste" },
      },
    ];
    await mount(`/admin/flags/${uid(1)}`);
    for (const t of [
      "Item: Tomato Paste",
      "Quantity: 12",
      "Unit cost: GHS 12.50",
      "Status: pending",
    ])
      expect(screen.getByText(t)).toBeTruthy();
    expect(api.signs).toEqual([
      {
        bucket: "purchase-photos",
        path: "buyer/sub.jpg",
        expiresInSeconds: 300,
      },
    ]);
    const img = screen.getByTestId("flag-photo");
    expect(img.props.source.uri).toContain("https://signed.test/");
    await act(async () => {
      fireEvent(img, "error");
    });
    expect(screen.getByText("Photo unavailable")).toBeTruthy();
  });

  it("photo_suspect: a failed signing shows Photo unavailable", async () => {
    server.flags = [flag(1, "photo_suspect", { reasons: ["duplicate_hash"] })];
    server.records["purchase_submissions"] = [
      {
        id: uid(1001),
        quantity: 1,
        unit_cost: 1,
        status: "pending",
        photo_path: "p.jpg",
        items: { name: "Tomato Paste" },
      },
    ];
    api.signError = new AdminApiError("server");
    await mount(`/admin/flags/${uid(1)}`);
    expect(screen.getByText("Photo unavailable")).toBeTruthy();
    expect(screen.getByText("Item: Tomato Paste")).toBeTruthy();
  });

  it("record missing: This record could not be found, Back, and the summary still shows", async () => {
    server.flags = [oversell(1)];
    server.records["sale_lines"] = [];
    await mount(`/admin/flags/${uid(1)}`);
    expect(screen.getByText("This record could not be found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByText("Sold 3 more than in stock")).toBeTruthy();
  });

  it("record read fails: Could not load the record with Retry; offline goes to the connection", async () => {
    server.flags = [oversell(1)];
    server.records["sale_lines"] = [SALE];
    server.recordError = new AdminApiError("server");
    await mount(`/admin/flags/${uid(1)}`);
    expect(screen.getByText("Could not load the record")).toBeTruthy();
    server.recordError = null;
    await press("Retry");
    expect(screen.getByText("Item: Tomato Paste")).toBeTruthy();
    server.recordError = offline();
    await act(async () => router.back());
    await act(async () => router.push(`/admin/flags/${uid(1)}` as never));
    await settle();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("a flag id that does not exist shows This flag could not be found and Back", async () => {
    await mount(`/admin/flags/${uid(77)}`);
    expect(screen.getByText("This flag could not be found")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("an id that is not a UUID never reaches the server", async () => {
    await mount("/admin/flags/not-a-uuid");
    expect(screen.getByText("This flag could not be found")).toBeTruthy();
    expect(api.requests).toHaveLength(0);
  });

  it("an open flag has the Resolve form; resolving shows the resolution", async () => {
    server.flags = [oversell(1)];
    server.records["sale_lines"] = [SALE];
    await mount(`/admin/flags/${uid(1)}`);
    await press("Resolve");
    await type("refunded in cash");
    await press("Confirm");
    expect(screen.getByText("Flag resolved")).toBeTruthy();
    expect(screen.getByText("Status: Resolved")).toBeTruthy();
    expect(screen.getByText("Resolved by Admin 3f9a1c2e")).toBeTruthy();
    expect(screen.getByText("Note: refunded in cash")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  });

  it("a resolved flag shows who, when and the note, and no Resolve button", async () => {
    server.flags = [resolved(1, "all good", 5)];
    server.records["sale_lines"] = [SALE];
    await mount(`/admin/flags/${uid(1)}`);
    expect(screen.getByText("Resolved by Admin 3f9a1c2e")).toBeTruthy();
    expect(screen.getByText("Resolved 16 Nov 2026, 12:05")).toBeTruthy();
    expect(screen.getByText("Note: all good")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  });
});
