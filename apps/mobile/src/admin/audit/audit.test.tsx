import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState } from "react-native";
import { ACCOUNTS, makeEnv, seedStore } from "../../auth/testing/harness";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";

// ---- fake server -----------------------------------------------------------

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACTOR = "aaaaaaaa-1111-4222-8333-444455556666";
const TARGET = "bbbbbbbb-1111-4222-8333-444455556666";

type Row = Record<string, unknown> & { id: string };

const at = (day: number, h = 0, m = 0, s = 0) =>
  new Date(Date.UTC(2026, 10, day, h, m, s)).toISOString();

/** An entry; `o` overrides any column. Entry n happened n minutes after 16 Nov 2026, 14:00. */
const entry = (n: number, o: object = {}) =>
  ({
    id: uid(n),
    actor_id: ACTOR,
    actor_email: "admin@example.com",
    action: "flag_resolved",
    target_type: "flag",
    target_id: TARGET,
    target_email: null,
    before: { status: "open" },
    after: { status: "resolved", resolution_note: "checked" },
    created_at: at(16, 14, n),
    ...o,
  }) as Row;

interface Server {
  rows: Row[];
  /** Thrown by the next read of the view (cleared by the test). */
  error: AdminApiError | null;
  /** A read whose path matches waits for the promise. */
  holds: Array<{ match: RegExp; promise: Promise<void> }>;
}

const response = (body: unknown): AdminResponse => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

const param = (path: string, name: string) => {
  const m = new RegExp(`[?&]${name}=([^&]*)`).exec(path);
  return m ? decodeURIComponent(m[1]!) : undefined;
};

function serve(api: FakeAdminApi): Server {
  const server: Server = { rows: [], error: null, holds: [] };
  api.request.mockImplementation(async (method: string, path: string) => {
    api.requests.push({ method, path, headers: {}, body: undefined });
    for (const h of server.holds) if (h.match.test(path)) await h.promise;
    if (!path.startsWith("admin_audit_log?")) throw new AdminApiError("server");
    if (server.error) throw server.error;
    let rows = server.rows.slice();
    const id = param(path, "id");
    if (id) return response(rows.filter((r) => `eq.${r.id}` === id));
    const action = param(path, "action");
    if (action) rows = rows.filter((r) => `eq.${r.action}` === action);
    rows.sort((a, b) => {
      const d =
        Date.parse(b.created_at as string) - Date.parse(a.created_at as string);
      return d !== 0 ? d : a.id < b.id ? 1 : -1;
    });
    const limit = Number(param(path, "limit"));
    const offset = Number(param(path, "offset") ?? 0);
    return response(rows.slice(offset, offset + limit));
  });
  return server;
}

// ---- harness ---------------------------------------------------------------

let api: FakeAdminApi;
let server: Server;
const offline = () => new AdminApiError("offline");

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-16T14:05:09Z"));
  api = makeFakeAdminApi({ pending: 0, flags: 0 });
  server = serve(api);
  setAdminApiForTests(api);
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation(() => ({ remove: () => {} }) as never);
});

afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = (ms_: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms_);
  });
const settle = async () => {
  for (let i = 0; i < 4; i++) await advance(0);
};

async function mount(url = "/admin/audit") {
  const env = makeEnv();
  seedStore(env.store, ACCOUNTS.admin);
  env.client.profileOverride = ACCOUNTS.admin.profile;
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: url });
  await settle();
}

const rowIds = () =>
  screen.queryAllByTestId(/^audit-0/).map((c) => c.props.testID as string);
const idsOf = (...ns: number[]) => ns.map((n) => `audit-${uid(n)}`);
const row = (n: number) => within(screen.getByTestId(`audit-${uid(n)}`));
const press = async (name: string) => {
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name }));
  });
  await settle();
};
const choose = async (name: string) => {
  await act(async () => {
    fireEvent.press(screen.getByRole("radio", { name }));
  });
  await settle();
};
const pull = async () => {
  const { refreshControl } = screen.getByTestId("admin-scroll").props;
  await act(async () => {
    refreshControl.props.onRefresh();
  });
  await settle();
};
/** Offline for real: the badge probe fails too, so it cannot say online again. */
const lose = (e: AdminApiError) => {
  server.error = e;
  api.pending = e;
  api.flags = e;
};
const regain = () => {
  server.error = null;
  api.pending = 0;
  api.flags = 0;
};
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
};
const auditReads = () =>
  api.requests.filter((r) => r.path.startsWith("admin_audit_log?"));

// ---- list ------------------------------------------------------------------

describe("audit list", () => {
  it("reads the admin_audit_log view, newest first, ties by id, 50 per page", async () => {
    server.rows = [
      entry(1, { created_at: at(16, 14, 0) }),
      entry(3, { created_at: at(16, 15, 0) }),
      entry(2, { created_at: at(16, 14, 0) }),
    ];
    await mount();
    expect(screen.getByRole("header", { name: "Audit" })).toBeTruthy();
    expect(rowIds()).toEqual(idsOf(3, 2, 1));
    expect(auditReads()[0]!.path).toContain(
      "&order=created_at.desc,id.desc&limit=50&offset=0",
    );
  });

  it("a row shows the actor, the action in words, the target and the time", async () => {
    server.rows = [
      entry(1, {
        action: "submission_approved",
        target_type: "submission",
        target_id: "12345678-aaaa-4bbb-8ccc-dddddddddddd",
        created_at: at(16, 14, 5),
      }),
    ];
    await mount();
    const r = row(1);
    expect(r.getByText("admin@example.com")).toBeTruthy();
    expect(r.getByText("Approved submission")).toBeTruthy();
    expect(r.getByText("Submission 12345678")).toBeTruthy();
    expect(r.getByText("16 Nov 2026, 14:05")).toBeTruthy();
  });

  it.each([
    ["submission_approved", "Approved submission"],
    ["submission_rejected", "Rejected submission"],
    ["stock_adjusted", "Adjusted stock"],
    ["flag_resolved", "Resolved flag"],
    ["user_created", "Created user"],
    ["user_role_changed", "Changed role"],
    ["user_deactivated", "Deactivated user"],
    ["user_reactivated", "Reactivated user"],
    ["item_created", "Created item"],
    ["item_updated", "Edited item"],
    ["item_deactivated", "Deactivated item"],
    ["item_reactivated", "Reactivated item"],
  ])("%s reads %s", async (action, words) => {
    server.rows = [entry(1, { action })];
    await mount();
    expect(row(1).getByText(words)).toBeTruthy();
  });

  it("a batch, a flag and a user target read as Batch, Flag and User", async () => {
    server.rows = [
      entry(1, { target_type: "batch" }),
      entry(2, { target_type: "flag" }),
      entry(3, {
        action: "user_created",
        target_type: "user",
        target_email: "new@example.com",
      }),
    ];
    await mount();
    expect(row(1).getByText("Batch bbbbbbbb")).toBeTruthy();
    expect(row(2).getByText("Flag bbbbbbbb")).toBeTruthy();
    expect(row(3).getByText("User new@example.com")).toBeTruthy();
  });

  it("a deleted actor shows Deleted user and the first 8 characters of the id", async () => {
    server.rows = [entry(1, { actor_email: null })];
    await mount();
    expect(row(1).getByText("Deleted user aaaaaaaa")).toBeTruthy();
  });

  it("an action the app does not know is shown as written", async () => {
    server.rows = [entry(1, { action: "price_set" })];
    await mount();
    expect(row(1).getByText("price_set")).toBeTruthy();
  });

  it("is read-only: every request is a GET and there is no button but Back", async () => {
    server.rows = [entry(1)];
    await mount();
    expect(api.requests.length).toBeGreaterThan(0);
    expect(api.requests.map((r) => r.method)).toEqual(
      api.requests.map(() => "GET"),
    );
    expect(
      screen.getAllByRole("button").map((b) => b.props.accessibilityLabel),
    ).toEqual(["Back"]);
    expect(screen.queryByRole("search")).toBeNull();
    expect(
      screen.queryAllByLabelText(/./).some((n) => n.type === "TextInput"),
    ).toBe(false);
  });

  it("an empty log says No audit entries yet", async () => {
    await mount();
    expect(screen.getByText("No audit entries yet")).toBeTruthy();
  });
});

// ---- paging ----------------------------------------------------------------

describe("load more", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      entry(i + 1, { created_at: at(16, 10, 0, i) }),
    );

  it("is offered only after a full page, appends the next page and never shows a row twice", async () => {
    server.rows = many(60);
    await mount();
    expect(rowIds()).toHaveLength(50);
    // An entry written meanwhile shifts the pages by one: row 11 comes again on page 2.
    server.rows.push(entry(99, { created_at: at(16, 12, 0) }));
    await press("Load more");
    const ids = rowIds();
    expect(ids).toHaveLength(new Set(ids).size);
    // The entry that moved past the page edge is picked up by the next refresh.
    expect(ids).toHaveLength(60);
    expect(auditReads().at(-1)!.path).toContain("limit=50&offset=50");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("is not offered after a short page", async () => {
    server.rows = many(49);
    await mount();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("a failure shows an inline retry and keeps the rows", async () => {
    server.rows = many(60);
    await mount();
    server.error = new AdminApiError("server");
    await press("Load more");
    expect(screen.getByText("Could not load more entries")).toBeTruthy();
    expect(rowIds()).toHaveLength(50);
    server.error = null;
    await press("Load more");
    expect(screen.queryByText("Could not load more entries")).toBeNull();
    expect(rowIds()).toHaveLength(60);
  });

  it("sends one request for two presses in the same frame", async () => {
    server.rows = many(60);
    await mount();
    const g = gate();
    server.holds.push({ match: /offset=50/, promise: g.promise });
    const button = screen.getByRole("button", { name: "Load more" });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    g.release();
    await settle();
    expect(
      auditReads().filter((r) => r.path.includes("offset=50")),
    ).toHaveLength(1);
  });

  it("stops offering more when the server says the offset is past the end", async () => {
    server.rows = many(50);
    await mount();
    server.error = new AdminApiError("server", undefined, {
      status: 416,
      code: "PGRST103",
    });
    await press("Load more");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText("Could not load more entries")).toBeNull();
    expect(rowIds()).toHaveLength(50);
  });
});

// ---- filter ----------------------------------------------------------------

describe("filter by action", () => {
  it("offers All and one choice per action, with the selected one ticked", async () => {
    server.rows = [entry(1)];
    await mount();
    expect(
      screen.getAllByRole("radio").map((r) => r.props.accessibilityLabel),
    ).toEqual([
      "All",
      "Approved submission",
      "Rejected submission",
      "Adjusted stock",
      "Resolved flag",
      "Created user",
      "Changed role",
      "Deactivated user",
      "Reactivated user",
      "Created item",
      "Edited item",
      "Deactivated item",
      "Reactivated item",
      "Changed password",
    ]);
    expect(
      within(screen.getByRole("radio", { name: "All" })).getByText("✓ All"),
    ).toBeTruthy();
    await choose("Adjusted stock");
    expect(
      within(screen.getByRole("radio", { name: "Adjusted stock" })).getByText(
        "✓ Adjusted stock",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("✓ All")).toBeNull();
    expect(
      screen.getByRole("radio", { name: "Adjusted stock" }).props
        .accessibilityState,
    ).toEqual({ checked: true });
  });

  it("choosing an action shows only that action from page 1, All shows everything", async () => {
    server.rows = [
      entry(1, { action: "stock_adjusted" }),
      entry(2, { action: "flag_resolved" }),
      entry(3, { action: "stock_adjusted" }),
    ];
    await mount();
    expect(rowIds()).toEqual(idsOf(3, 2, 1));
    await choose("Adjusted stock");
    expect(rowIds()).toEqual(idsOf(3, 1));
    expect(auditReads().at(-1)!.path).toContain(
      "&action=eq.stock_adjusted&order=created_at.desc,id.desc&limit=50&offset=0",
    );
    await choose("All");
    expect(rowIds()).toEqual(idsOf(3, 2, 1));
    expect(auditReads().at(-1)!.path).not.toContain("action=");
  });

  it("choosing an item action ticks it and shows only those entries", async () => {
    server.rows = [
      entry(1, { action: "item_created", target_type: "item" }),
      entry(2, { action: "item_updated", target_type: "item" }),
      entry(3, { action: "item_deactivated", target_type: "item" }),
      entry(4, { action: "item_reactivated", target_type: "item" }),
      entry(5, { action: "item_updated", target_type: "item" }),
    ];
    await mount();
    await choose("Edited item");
    expect(
      within(screen.getByRole("radio", { name: "Edited item" })).getByText(
        "✓ Edited item",
      ),
    ).toBeTruthy();
    expect(rowIds()).toEqual(idsOf(5, 2));
    expect(auditReads().at(-1)!.path).toContain("&action=eq.item_updated&");
    await choose("Reactivated item");
    expect(rowIds()).toEqual(idsOf(4));
    await choose("Created item");
    expect(rowIds()).toEqual(idsOf(1));
    await choose("Deactivated item");
    expect(rowIds()).toEqual(idsOf(3));
  });

  it("loading more under a filter keeps the filter", async () => {
    server.rows = Array.from({ length: 55 }, (_, i) =>
      entry(i + 1, { action: "user_created", created_at: at(16, 10, 0, i) }),
    );
    server.rows.push(entry(100, { action: "flag_resolved" }));
    await mount();
    await choose("Created user");
    await press("Load more");
    expect(auditReads().at(-1)!.path).toContain("action=eq.user_created");
    expect(auditReads().at(-1)!.path).toContain("offset=50");
    expect(rowIds()).toHaveLength(55);
  });

  it("an answer for the old filter never replaces the rows of the new one", async () => {
    server.rows = [
      entry(1, { action: "stock_adjusted" }),
      entry(2, { action: "flag_resolved" }),
    ];
    await mount();
    const g = gate();
    server.holds.push({
      match: /action=eq\.stock_adjusted/,
      promise: g.promise,
    });
    await choose("Adjusted stock");
    await choose("Resolved flag");
    g.release();
    await settle();
    expect(rowIds()).toEqual(idsOf(2));
  });

  it("an empty filter says No entries of this type", async () => {
    server.rows = [entry(1, { action: "flag_resolved" })];
    await mount();
    await choose("Created user");
    expect(screen.getByText("No entries of this type")).toBeTruthy();
    expect(screen.queryByText("No audit entries yet")).toBeNull();
  });
});

// ---- offline and errors ----------------------------------------------------

describe("offline and errors", () => {
  it("an offline answer shows the message instead of the screen", async () => {
    server.rows = [entry(1)];
    lose(offline());
    await mount();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByTestId(`audit-${uid(1)}`)).toBeNull();
    regain();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(rowIds()).toEqual(idsOf(1));
  });

  it("a timeout is reported too", async () => {
    lose(new AdminApiError("timeout"));
    await mount();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("the filter survives the offline view", async () => {
    server.rows = [
      entry(1, { action: "stock_adjusted" }),
      entry(2, { action: "flag_resolved" }),
    ];
    await mount();
    await choose("Adjusted stock");
    lose(offline());
    await pull();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    regain();
    await advance(5000);
    expect(
      within(screen.getByRole("radio", { name: "Adjusted stock" })).getByText(
        "✓ Adjusted stock",
      ),
    ).toBeTruthy();
    expect(rowIds()).toEqual(idsOf(1));
  });

  it("a first-load failure shows an error with Retry", async () => {
    server.rows = [entry(1)];
    server.error = new AdminApiError("server");
    await mount();
    expect(screen.getByText("Could not load the audit log")).toBeTruthy();
    server.error = null;
    await press("Retry");
    expect(rowIds()).toEqual(idsOf(1));
    expect(screen.queryByText("Could not load the audit log")).toBeNull();
  });

  it("a 403 answer shows the error state, never data", async () => {
    server.rows = [entry(1)];
    server.error = new AdminApiError("forbidden", undefined, { status: 403 });
    await mount();
    expect(screen.getByText("Could not load the audit log")).toBeTruthy();
    expect(rowIds()).toEqual([]);
  });

  it("a failed refresh keeps the rows on screen", async () => {
    server.rows = [entry(1)];
    await mount();
    server.error = new AdminApiError("server");
    await pull();
    expect(screen.getByText("Could not refresh the list")).toBeTruthy();
    expect(rowIds()).toEqual(idsOf(1));
    server.error = null;
    await pull();
    expect(screen.queryByText("Could not refresh the list")).toBeNull();
  });

  it("pull to refresh reloads page 1", async () => {
    server.rows = [entry(1)];
    await mount();
    server.rows.push(entry(2, { created_at: at(16, 15, 0) }));
    await pull();
    expect(rowIds()).toEqual(idsOf(2, 1));
    expect(auditReads().at(-1)!.path).toContain("offset=0");
  });

  it("does not poll", async () => {
    server.rows = [entry(1)];
    await mount();
    const n = auditReads().length;
    await advance(120_000);
    expect(auditReads()).toHaveLength(n);
  });
});

// ---- detail ----------------------------------------------------------------

describe("audit entry", () => {
  it("opens from a row and shows the entry, Before and After as name: value", async () => {
    server.rows = [
      entry(1, {
        action: "submission_approved",
        target_type: "submission",
        target_id: "12345678-aaaa-4bbb-8ccc-dddddddddddd",
        before: { status: "pending" },
        after: {
          status: "approved",
          quantity: 10,
          batch_status: "active",
          selling_price: 1500,
          cost_price: 1000,
        },
      }),
    ];
    await mount();
    await act(async () => {
      fireEvent.press(screen.getByTestId(`audit-${uid(1)}`));
    });
    await settle();
    expect(screen).toHavePathname(`/admin/audit/${uid(1)}`);
    expect(auditReads().at(-1)!.path).toContain(`&id=eq.${uid(1)}`);
    expect(screen.getByRole("header", { name: "Audit entry" })).toBeTruthy();
    expect(screen.getByText("admin@example.com")).toBeTruthy();
    expect(screen.getByText("Approved submission")).toBeTruthy();
    expect(screen.getByText("Submission 12345678")).toBeTruthy();
    expect(screen.getByText("16 Nov 2026, 14:01")).toBeTruthy();
    const before = within(screen.getByTestId("audit-before"));
    expect(before.getByText("status: pending")).toBeTruthy();
    const after = within(screen.getByTestId("audit-after"));
    expect(after.getByText("status: approved")).toBeTruthy();
    expect(after.getByText("quantity: 10")).toBeTruthy();
    expect(after.getByText("batch_status: active")).toBeTruthy();
    // Prices are pesewas shown through formatGhs: 1500 is GHS 15.00.
    expect(after.getByText("selling_price: GHS 15.00")).toBeTruthy();
    expect(after.getByText("cost_price: GHS 10.00")).toBeTruthy();
  });

  it("a null before reads Nothing before", async () => {
    server.rows = [
      entry(1, {
        action: "user_created",
        target_type: "user",
        target_email: "new@example.com",
        before: null,
        after: { role: "buyer", active: true },
      }),
    ];
    await mount(`/admin/audit/${uid(1)}`);
    expect(
      within(screen.getByTestId("audit-before")).getByText("Nothing before"),
    ).toBeTruthy();
    expect(screen.getByText("User new@example.com")).toBeTruthy();
    expect(
      within(screen.getByTestId("audit-after")).getByText("active: true"),
    ).toBeTruthy();
  });

  describe("item entries", () => {
    const ITEM = {
      name: "Tin of milk",
      barcode: null,
      unit: "400g tin",
      reorder_threshold: 12,
      target_stock: 40,
      active: true,
    };
    const itemEntry = (action: string, before: object | null, after: object) =>
      entry(1, { action, target_type: "item", before, after });

    it("the row target reads Item <name>, or Item <8 characters of the id> without a name", async () => {
      server.rows = [
        itemEntry("item_created", null, ITEM),
        entry(2, { action: "item_updated", target_type: "item", after: {} }),
      ];
      await mount();
      expect(row(1).getByText("Item Tin of milk")).toBeTruthy();
      expect(row(1).getByText("Created item")).toBeTruthy();
      expect(row(2).getByText("Item bbbbbbbb")).toBeTruthy();
    });

    it("item_created shows Nothing before and the six fields after, plain integers, barcode: null", async () => {
      server.rows = [itemEntry("item_created", null, ITEM)];
      await mount(`/admin/audit/${uid(1)}`);
      expect(
        within(screen.getByTestId("audit-before")).getByText("Nothing before"),
      ).toBeTruthy();
      const after = within(screen.getByTestId("audit-after"));
      for (const line of [
        "name: Tin of milk",
        "barcode: null",
        "unit: 400g tin",
        "reorder_threshold: 12",
        "target_stock: 40",
        "active: true",
      ])
        expect(after.getByText(line)).toBeTruthy();
      expect(screen.getByText("Created item")).toBeTruthy();
      expect(screen.getByText("Item Tin of milk")).toBeTruthy();
    });

    it.each([
      [
        "item_updated",
        "Edited item",
        { name: "Tinned milk", reorder_threshold: 15 },
      ],
      ["item_deactivated", "Deactivated item", { active: false }],
      ["item_reactivated", "Reactivated item", { active: true }],
    ])(
      "%s shows Before and After with all six fields",
      async (action, words, change) => {
        const before =
          action === "item_reactivated" ? { ...ITEM, active: false } : ITEM;
        server.rows = [itemEntry(action, before, { ...before, ...change })];
        await mount(`/admin/audit/${uid(1)}`);
        expect(screen.getByText(words)).toBeTruthy();
        const b = within(screen.getByTestId("audit-before"));
        const a = within(screen.getByTestId("audit-after"));
        expect(b.getByText("reorder_threshold: 12")).toBeTruthy();
        expect(b.getByText(`active: ${before.active}`)).toBeTruthy();
        expect(b.getByText("barcode: null")).toBeTruthy();
        expect(a.getByText("target_stock: 40")).toBeTruthy();
        expect(a.getByText("unit: 400g tin")).toBeTruthy();
        const next = { ...before, ...change };
        expect(a.getByText(`name: ${next.name}`)).toBeTruthy();
        expect(
          a.getByText(`reorder_threshold: ${next.reorder_threshold}`),
        ).toBeTruthy();
        expect(a.getByText(`active: ${next.active}`)).toBeTruthy();
      },
    );
  });

  it("a deleted actor shows Deleted user on the detail too", async () => {
    server.rows = [entry(1, { actor_email: null })];
    await mount(`/admin/audit/${uid(1)}`);
    expect(screen.getByText("Deleted user aaaaaaaa")).toBeTruthy();
  });

  it("an id that does not exist says so, and Back is offered", async () => {
    await mount(`/admin/audit/${uid(7)}`);
    expect(screen.getByText("This entry no longer exists")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("an id that is not a UUID says so without asking the server", async () => {
    await mount("/admin/audit/not-an-id");
    expect(screen.getByText("This entry no longer exists")).toBeTruthy();
    expect(auditReads()).toHaveLength(0);
  });

  it("is read-only: GET only, no button but Back", async () => {
    server.rows = [entry(1)];
    await mount(`/admin/audit/${uid(1)}`);
    expect(api.requests.map((r) => r.method)).toEqual(
      api.requests.map(() => "GET"),
    );
    expect(
      screen.getAllByRole("button").map((b) => b.props.accessibilityLabel),
    ).toEqual(["Back"]);
  });

  it("offline shows the message and reports the failure", async () => {
    server.rows = [entry(1)];
    lose(offline());
    await mount(`/admin/audit/${uid(1)}`);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    regain();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(screen.getByText("Resolved flag")).toBeTruthy();
  });

  it("a failure shows an error with Retry; a 403 never shows data", async () => {
    server.rows = [entry(1)];
    server.error = new AdminApiError("forbidden", undefined, { status: 403 });
    await mount(`/admin/audit/${uid(1)}`);
    expect(screen.getByText("Could not load the entry")).toBeTruthy();
    expect(screen.queryByTestId("audit-entry")).toBeNull();
    server.error = null;
    await press("Retry");
    expect(screen.getByTestId("audit-entry")).toBeTruthy();
  });
});
