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
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
} from "../../auth/testing/harness";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { APPROVALS_POLL_MS, REJECT_REASON_MAX } from "../constants";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";
import { flagsPath, QUEUE_PATH } from "./queue";

// ---- fake server -----------------------------------------------------------

const BUYER = "3f9a1c2e-1111-4222-8333-444455556666";

type Row = Record<string, unknown> & { id: string };

const item = (o: Record<string, unknown> = {}) => ({
  id: "item-1",
  name: "Tomato Paste",
  unit: "400g tin",
  barcode: "5449000000996",
  created_by: null,
  creator: null,
  inventory_batches: [{ count: 1 }],
  ...o,
});
const sub = (id: string, o: Record<string, unknown> = {}): Row => ({
  id,
  mode: "melchior",
  quantity: 12,
  unit_cost: 1250,
  total_paid: null,
  photo_path: null,
  buyer_id: BUYER,
  captured_at: "2026-11-16T13:58:00+00:00",
  created_at: "2026-11-16T14:05:00.123456+00:00",
  items: item(),
  ...o,
});
const makola = (id: string, o: Record<string, unknown> = {}) =>
  sub(id, {
    mode: "makola",
    total_paid: 15000,
    photo_path: `${BUYER}/${id}.jpg`,
    ...o,
  });

type Outcome = AdminApiError | { status?: number; body?: unknown };

interface Server {
  rows: Row[];
  /** Overrides the total of `Content-Range`. */
  total?: number;
  flags: Array<{ reference_id: string; details: unknown }>;
  /** Answers of the next GETs of the queue, before the rows. */
  queueError: AdminApiError | null;
  flagsError: AdminApiError | null;
  /** Raw override of the queue answer. */
  rawQueue?: { body: unknown; range: string | null };
  /** Answers of the next rpc calls, in order; 200 when empty. */
  rpc: Outcome[];
  holdRpc: Promise<void> | null;
  holdQueue: Promise<void> | null;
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

/** A server whose lists change during a test; `api.requests` still records every call. */
function serve(api: FakeAdminApi, rows: Row[] = []): Server {
  const server: Server = {
    rows,
    flags: [],
    queueError: null,
    flagsError: null,
    rpc: [],
    holdRpc: null,
    holdQueue: null,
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
      if (path.startsWith("purchase_submissions")) {
        const err = server.queueError;
        const snapshot = server.rows.slice(0, 20);
        const total = server.total ?? server.rows.length;
        if (server.holdQueue) await server.holdQueue;
        if (err) throw err;
        if (server.rawQueue)
          return response(200, server.rawQueue.body, {
            ...(server.rawQueue.range
              ? { "Content-Range": server.rawQueue.range }
              : {}),
          });
        const range =
          snapshot.length === 0 ? "*/0" : `0-${snapshot.length - 1}/${total}`;
        return response(snapshot.length < total ? 206 : 200, snapshot, {
          "Content-Range": range,
        });
      }
      if (path.startsWith("flags")) {
        if (server.flagsError) throw server.flagsError;
        return response(200, server.flags);
      }
      if (path.startsWith("rpc/")) {
        if (server.holdRpc) await server.holdRpc;
        const out = server.rpc.shift() ?? { status: 200, body: null };
        if (out instanceof AdminApiError) throw out;
        const id = (opts.body as { submission_id: string }).submission_id;
        server.rows = server.rows.filter((r) => r.id !== id);
        return response(out.status ?? 200, out.body ?? null);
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
  api = makeFakeAdminApi({ pending: 3, flags: 0 });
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
const settle = () => advance(0);
const appState = (s: string) =>
  act(async () => {
    handlers.slice().forEach((h) => h(s));
  });

async function mount(user: Account | null, url = "/admin/approvals") {
  const env = makeEnv();
  if (user) {
    seedStore(env.store, user);
    env.client.profileOverride = user.profile;
  }
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", { initialUrl: url });
  await settle();
  return { env, view };
}
const mountApprovals = () => mount(ACCOUNTS.admin);

const queueCalls = () =>
  api.requests.filter((r) => r.path.startsWith("purchase_submissions")).length;
const flagCalls = () =>
  api.requests.filter((r) => r.path.startsWith("flags")).length;
const rpcCalls = () => api.requests.filter((r) => r.path.startsWith("rpc/"));
const card = (id: string) => screen.getByTestId(`approval-${id}`);
const press = (
  name: string,
  scope: Pick<typeof screen, "getByRole"> = screen,
) => fireEvent.press(scope.getByRole("button", { name }));
const price = (id: string) =>
  within(card(id)).getByLabelText("Selling price (GHS)");
const type = (id: string, text: string) =>
  fireEvent.changeText(price(id), text);

// ---- A. list ---------------------------------------------------------------

describe("A. list", () => {
  it("A1: the heading, Back and the exact request", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(screen).toHavePathname("/admin/approvals");
    expect(screen.getByRole("header", { name: "Approvals" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    const first = api.requests[0]!;
    expect(first.method).toBe("GET");
    expect(first.path).toBe(QUEUE_PATH);
    expect(first.headers).toEqual({ Prefer: "count=exact" });
  });

  it("A2: rows in the order the server returned them, with the count", async () => {
    server.rows = [sub("a"), sub("c"), sub("b")];
    await mountApprovals();
    expect(screen.getByText("3 waiting")).toBeTruthy();
    expect(
      screen.getAllByTestId(/^approval-/).map((c) => c.props.testID as string),
    ).toEqual(["approval-a", "approval-c", "approval-b"]);
  });

  it("A3: a Melchior row", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    const c = within(card("s1"));
    for (const t of [
      "Melchior",
      "Buyer 3f9a1c2e",
      "Tomato Paste (400g tin)",
      "Quantity: 12",
      "Unit cost: GHS 12.50",
      "Barcode: 5449000000996",
      "Submitted 16 Nov 2026, 14:05",
      "Captured 16 Nov 2026, 13:58",
    ])
      expect(c.getByText(t)).toBeTruthy();
  });

  it("A3b: a Buyer with a name shows `Buyer <name>`", async () => {
    server.rows = [sub("s1", { profiles: { display_name: "Kofi Mensah" } })];
    await mountApprovals();
    const c = within(card("s1"));
    expect(c.getByText("Buyer Kofi Mensah")).toBeTruthy();
    expect(c.queryByText("Buyer 3f9a1c2e")).toBeNull();
  });

  it.each([
    ["a null name", { profiles: { display_name: null } }],
    ["a blank name", { profiles: { display_name: "   " } }],
    ["a null embed", { profiles: null }],
    ["a missing embed", {}],
  ])("A3c: %s shows the first 8 characters of the id", async (_n, o) => {
    server.rows = [sub("s1", o)];
    await mountApprovals();
    const c = within(card("s1"));
    expect(c.getByText("Buyer 3f9a1c2e")).toBeTruthy();
    expect(c.queryByText("Buyer ")).toBeNull();
  });

  it("A3d: an 80-character name is cut to two lines and the buttons keep their size", async () => {
    const long = "Abena Serwaa Boateng-Mensah ".repeat(3).trim().slice(0, 80);
    server.rows = [sub("s1", { profiles: { display_name: long } })];
    await mountApprovals();
    const c = within(card("s1"));
    const label = c.getByText(`Buyer ${long}`);
    expect(label.props.numberOfLines).toBe(2);
    for (const b of c.getAllByRole("button")) {
      const flat = Object.assign(
        {},
        ...[b.props.style].flat(Infinity).filter(Boolean),
      ) as { minHeight?: number; height?: number };
      expect(flat.minHeight ?? flat.height ?? 0).toBeGreaterThanOrEqual(48);
    }
  });

  it("A3: a null barcode shows `Barcode: none`", async () => {
    server.rows = [sub("s1", { items: item({ barcode: null }) })];
    await mountApprovals();
    expect(within(card("s1")).getByText("Barcode: none")).toBeTruthy();
  });

  it("A4: a Makola row shows the stored unit cost and no barcode", async () => {
    server.rows = [makola("m1", { unit_cost: 1251 })];
    await mountApprovals();
    const c = within(card("m1"));
    expect(c.getByText("Makola")).toBeTruthy();
    expect(c.getByText("Total paid: GHS 150.00")).toBeTruthy();
    expect(c.getByText("Unit cost: GHS 12.51 (calculated)")).toBeTruthy();
    expect(c.queryByText(/Barcode/)).toBeNull();
  });

  it("A6: `new item` shows only for a buyer-created item with no batch", async () => {
    const mk = (id: string, o: Record<string, unknown>) =>
      sub(id, { items: item(o) });
    server.rows = [
      mk("yes", {
        created_by: "u",
        creator: { role: "buyer" },
        inventory_batches: [{ count: 0 }],
      }),
      mk("batch", {
        created_by: "u",
        creator: { role: "buyer" },
        inventory_batches: [{ count: 1 }],
      }),
      mk("admin", {
        created_by: "u",
        creator: { role: "admin" },
        inventory_batches: [{ count: 0 }],
      }),
      mk("null", { inventory_batches: [{ count: 0 }] }),
    ];
    await mountApprovals();
    expect(within(card("yes")).getByText("new item")).toBeTruthy();
    for (const id of ["batch", "admin", "null"])
      expect(within(card(id)).queryByText("new item")).toBeNull();
  });

  it("A7: the photo_suspect line, its reasons, and no line without a flag", async () => {
    server.rows = [sub("a"), sub("b"), sub("c"), sub("d"), sub("e"), sub("f")];
    server.flags = [
      {
        reference_id: "a",
        details: {
          reasons: ["duplicate_hash", "time_gap"],
          gap_seconds: 90000,
        },
      },
      {
        reference_id: "b",
        details: { reasons: ["time_gap"], gap_seconds: -400 },
      },
      { reference_id: "c", details: { reasons: ["time_gap"], gap_seconds: 0 } },
      { reference_id: "d", details: { reasons: ["x"] } },
      { reference_id: "e", details: { reasons: [] } },
    ];
    await mountApprovals();
    const line = (id: string) =>
      within(card(id)).getByRole("alert").props.children;
    expect(line("a")).toBe(
      "Suspect photo: same photo as an earlier submission; photo taken more than 24 h before upload",
    );
    expect(line("b")).toBe("Suspect photo: photo time is in the future");
    expect(line("c")).toBe(
      "Suspect photo: photo time does not match the upload",
    );
    expect(line("d")).toBe("Suspect photo: unknown reason (x)");
    expect(line("e")).toBe("Suspect photo: reason unknown");
    expect(within(card("f")).queryByText(/Suspect photo/)).toBeNull();
  });

  it("A8: the flags request carries the loaded ids and is not sent for an empty list", async () => {
    server.rows = [sub("a"), sub("b")];
    await mountApprovals();
    expect(api.requests[1]).toMatchObject({
      method: "GET",
      path: flagsPath(["a", "b"]),
    });
    server.rows = [];
    api.requests.length = 0;
    await advance(APPROVALS_POLL_MS);
    expect(queueCalls()).toBe(1);
    expect(flagCalls()).toBe(0);
  });

  it("A9: more than 20 pending shows the oldest 20 of the total", async () => {
    server.rows = Array.from({ length: 20 }, (_, i) =>
      sub(`s${String(i).padStart(2, "0")}`),
    );
    server.total = 57;
    await mountApprovals();
    expect(
      screen.getByText("Showing the oldest 20 of 57 waiting"),
    ).toBeTruthy();
    expect(api.requests[0]!.path).toContain("&limit=20");
  });

  it("A10: an empty queue shows exactly `nothing waiting` and no count", async () => {
    await mountApprovals();
    expect(screen.getByText("nothing waiting")).toBeTruthy();
    expect(screen.queryByText(/^\d+ waiting$/)).toBeNull();
    expect(screen.queryByText(/Showing the oldest/)).toBeNull();
  });

  it("A11: Loading... on the first load", async () => {
    let release!: () => void;
    server.holdQueue = new Promise((r) => (release = r));
    await mountApprovals();
    expect(screen.getByText("Loading...")).toBeTruthy();
    server.holdQueue = null;
    release();
    await settle();
    expect(screen.queryByText("Loading...")).toBeNull();
  });

  it("A11: a failed first load shows the error and Try again loads again", async () => {
    server.queueError = new AdminApiError("server");
    await mountApprovals();
    expect(screen.getByText("Could not load submissions")).toBeTruthy();
    expect(screen.queryByText("Loading...")).toBeNull();
    server.queueError = null;
    server.rows = [sub("s1")];
    await press("Try again");
    await settle();
    expect(screen.queryByText("Could not load submissions")).toBeNull();
    expect(card("s1")).toBeTruthy();
  });

  it.each([
    ["a body that is not an array", { body: { a: 1 }, range: "0-0/1" }],
    ["a missing Content-Range", { body: [sub("s1")], range: null }],
    [
      "a non-integer quantity",
      { body: [sub("s1", { quantity: 1.5 })], range: "0-0/1" },
    ],
  ])("A11: %s gives the same error state", async (_n, raw) => {
    server.rawQueue = raw;
    await mountApprovals();
    expect(screen.getByText("Could not load submissions")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

// ---- B. photo --------------------------------------------------------------

describe("B. photo", () => {
  const LABEL = "Photo for Tomato Paste, tap to enlarge";
  const anyText = () => JSON.stringify(screen.toJSON());

  it("B1: signs the stored path for 300 s; the URL is never text", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    expect(api.signs).toEqual([
      {
        bucket: "purchase-photos",
        path: `${BUYER}/m1.jpg`,
        expiresInSeconds: 300,
      },
    ]);
    expect(screen.getByLabelText(LABEL)).toBeTruthy();
    expect(screen.getByTestId("photo-thumb").props.source).toEqual({
      uri: expect.stringContaining("https://signed.test/"),
    });
    expect(screen.queryByText(/signed\.test/)).toBeNull();
    expect(anyText()).not.toContain("accessibilityHint");
  });

  it("B1: a Melchior row has no photo", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(api.signs).toHaveLength(0);
    expect(screen.queryByTestId("photo-thumb")).toBeNull();
  });

  it("B1: a Makola row without a path shows `No photo`", async () => {
    server.rows = [makola("m1", { photo_path: null })];
    await mountApprovals();
    expect(screen.getByText("No photo")).toBeTruthy();
    expect(api.signs).toHaveLength(0);
  });

  it("B2: a sign error shows the failure and Retry signs a new URL", async () => {
    server.rows = [makola("m1")];
    api.signError = new AdminApiError("server");
    await mountApprovals();
    expect(screen.getByText("Photo could not be loaded")).toBeTruthy();
    api.signError = null;
    await press("Retry");
    await settle();
    expect(api.signs).toHaveLength(2);
    expect(screen.queryByText("Photo could not be loaded")).toBeNull();
    expect(screen.getByTestId("photo-thumb").props.source.uri).toContain("n=2");
  });

  it("B2: an image error shows the failure; Retry shows a second, different URL", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    const first = screen.getByTestId("photo-thumb").props.source.uri;
    await fireEvent(screen.getByTestId("photo-thumb"), "error");
    await settle();
    expect(screen.getByText("Photo could not be loaded")).toBeTruthy();
    await press("Retry");
    await settle();
    expect(api.signs).toHaveLength(2);
    const second = screen.getByTestId("photo-thumb").props.source.uri;
    expect(second).not.toBe(first);
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])("B2: a %s sign error is reported to the connection", async (_n, make) => {
    server.rows = [makola("m1")];
    api.signError = make();
    await mountApprovals();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("B2: a server sign error is not reported (no offline view)", async () => {
    server.rows = [makola("m1")];
    api.signError = new AdminApiError("server");
    await mountApprovals();
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
  });

  it("B3: tapping opens the modal with Close; Close and the back button close it", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    await fireEvent.press(screen.getByLabelText(LABEL));
    await settle();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.getByTestId("photo-full").props.resizeMode).toBe("contain");
    // No pinch or pan handling.
    expect(screen.getByTestId("photo-full").props.onTouchStart).toBeUndefined();
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/maximumZoomScale/);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    await press("Close");
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    await fireEvent.press(screen.getByLabelText(LABEL));
    await settle();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    await fireEvent(screen.getByTestId("photo-modal"), "requestClose");
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    // No pinch or pan handling.
  });

  it("B4: within 240 s the cached URL is reused; after it a new one is signed first", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    expect(api.signs).toHaveLength(1);
    await advance(100_000);
    await fireEvent.press(screen.getByLabelText(LABEL));
    await settle();
    expect(api.signs).toHaveLength(1);
    await press("Close");
    await advance(150_000);
    await fireEvent.press(screen.getByLabelText(LABEL));
    await settle();
    expect(api.signs).toHaveLength(2);
    expect(screen.getByTestId("photo-full").props.source.uri).toContain("n=2");
  });

  it("B4: the modal shows Loading photo... while it signs a new URL", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    await advance(250_000);
    let release!: () => void;
    api.signStoragePath.mockImplementationOnce(
      (b: string, p: string, e: number) =>
        new Promise<string>((r) => {
          api.signs.push({ bucket: b, path: p, expiresInSeconds: e });
          release = () => r("https://signed.test/late?n=9");
        }),
    );
    await fireEvent.press(screen.getByLabelText(LABEL));
    expect(screen.getByText("Loading photo...")).toBeTruthy();
    await act(async () => release());
    expect(screen.getByTestId("photo-full").props.source.uri).toContain("n=9");
  });

  it("B4: a sign error in the modal shows Retry and Close", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    await advance(250_000);
    api.signError = new AdminApiError("server");
    await fireEvent.press(screen.getByLabelText(LABEL));
    await settle();
    expect(screen.getByText("Photo could not be loaded")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("B5: a list refresh does not sign again", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    const before = queueCalls();
    await advance(APPROVALS_POLL_MS * 3);
    expect(queueCalls()).toBeGreaterThan(before);
    expect(api.signs).toHaveLength(1);
  });
});

// ---- C. selling price and margin -------------------------------------------

describe("C. selling price and margin", () => {
  it.each([
    ["", "Enter the selling price"],
    ["0", "Selling price must be more than 0"],
    ["0.00", "Selling price must be more than 0"],
    ["-5", "Enter the selling price as a number, for example 12.50"],
    ["abc", "Enter the selling price as a number, for example 12.50"],
    ["1.234", "Use at most 2 decimal places"],
    ["12,5", "Do not use commas. Write 12.50"],
    ["1e3", "Enter the selling price as a number, for example 12.50"],
    [".", "Enter the selling price as a number, for example 12.50"],
  ])(
    "C1: `%s` shows its error and Approve sends nothing",
    async (text, error) => {
      server.rows = [sub("s1")];
      await mountApprovals();
      if (text !== "") await type("s1", text);
      await press("Approve", within(card("s1")));
      await settle();
      expect(within(card("s1")).getByText(error)).toBeTruthy();
      expect(rpcCalls()).toHaveLength(0);
      expect(within(card("s1")).queryByText(/^Margin/)).toBeNull();
    },
  );

  it("C1: the error of an empty field shows only after Approve is pressed", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(
      within(card("s1")).queryByText("Enter the selling price"),
    ).toBeNull();
    await press("Approve", within(card("s1")));
    expect(
      within(card("s1")).getByText("Enter the selling price"),
    ).toBeTruthy();
  });

  it.each([
    ["12.5", 1250],
    ["12.50", 1250],
    ["0.01", 1],
  ])("C1: `%s` is accepted and sends %i pesewas", async (text, pesewas) => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await type("s1", text);
    await press("Approve", within(card("s1")));
    await settle();
    expect(rpcCalls()[0]!.body).toEqual({
      submission_id: "s1",
      selling_price: pesewas,
    });
  });

  it("C2: the margin lines update on every keystroke", async () => {
    server.rows = [sub("s1", { unit_cost: 1000 })];
    await mountApprovals();
    const c = within(card("s1"));
    const lines = () => [
      c.queryByText(/^Margin per unit/)?.props.children,
      c.queryByText(/^Margin: /)?.props.children,
    ];
    await type("s1", "1");
    expect(lines()).toEqual(["Margin per unit: -GHS 9.00", "Margin: -900.0%"]);
    await type("s1", "12");
    expect(lines()).toEqual(["Margin per unit: GHS 2.00", "Margin: 16.7%"]);
    await type("s1", "12.");
    expect(lines()).toEqual(["Margin per unit: GHS 2.00", "Margin: 16.7%"]);
    await type("s1", "12.5");
    expect(lines()).toEqual(["Margin per unit: GHS 2.50", "Margin: 20.0%"]);
    await type("s1", "12.5x");
    expect(lines()).toEqual([undefined, undefined]);
  });

  it("C3: below the cost shows the warning (role alert) and Approve still works", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await type("s1", "10");
    const text =
      "Warning: this price is below the cost. You will lose GHS 2.50 on each unit.";
    const warning = within(card("s1")).getByText(text);
    expect(warning.props.accessibilityRole).toBe("alert");
    expect(
      within(card("s1")).getByText("Margin per unit: -GHS 2.50"),
    ).toBeTruthy();
    expect(within(card("s1")).getByText("Margin: -25.0%")).toBeTruthy();
    await press("Approve", within(card("s1")));
    await settle();
    expect(rpcCalls()).toHaveLength(1);
  });

  it("C3: a price equal to the cost shows no warning", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await type("s1", "12.50");
    expect(within(card("s1")).queryByText(/Warning/)).toBeNull();
    expect(
      within(card("s1")).getByText("Margin per unit: GHS 0.00"),
    ).toBeTruthy();
  });
});

// ---- D. approve ------------------------------------------------------------

describe("D. approve", () => {
  const approve = async (id = "s1", text = "12.50") => {
    await type(id, text);
    await press("Approve", within(card(id)));
    await settle();
  };

  it("D1: sends the RPC, removes the row, shows the result and refreshes the badge", async () => {
    server.rows = [sub("s1"), sub("s2")];
    await mountApprovals();
    const countsBefore = api.count.mock.calls.length;
    api.pending = 1;
    await approve();
    expect(rpcCalls()).toHaveLength(1);
    expect(rpcCalls()[0]).toMatchObject({
      method: "POST",
      path: "rpc/approve_submission",
      body: { submission_id: "s1", selling_price: 1250 },
    });
    expect(JSON.stringify(rpcCalls()[0]!.body)).toBe(
      '{"submission_id":"s1","selling_price":1250}',
    );
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(card("s2")).toBeTruthy();
    expect(screen.getByText("Approved Tomato Paste at GHS 12.50")).toBeTruthy();
    expect(api.count.mock.calls.length).toBeGreaterThan(countsBefore);
    await press("Back");
    await settle();
    expect(
      screen.getByRole("link", { name: "Approvals, 1 pending submission" }),
    ).toBeTruthy();
  });

  it("D1: Dismiss clears the result", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await approve();
    await press("Dismiss");
    expect(screen.queryByText(/^Approved/)).toBeNull();
  });

  it.each([
    ["55000", sqlstate("55000"), "Already actioned", true],
    ["P0002", sqlstate("P0002"), "Submission not found", true],
    ["42501", sqlstate("42501"), "You are not allowed to do this", false],
    [
      "22023",
      sqlstate("22023"),
      "The price was rejected. Check it and try again",
      false,
    ],
    [
      "unauthorized",
      new AdminApiError("unauthorized"),
      "Your session ended. Sign out and sign in again.",
      false,
    ],
    [
      "server",
      new AdminApiError("server", undefined, { status: 500 }),
      "Something went wrong. Try again.",
      false,
    ],
  ])("D2: %s", async (_n, error, message, removed) => {
    server.rows = [sub("s1")];
    server.rpc = [error];
    await mountApprovals();
    await approve();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId("approval-s1") === null).toBe(removed);
    if (!removed) {
      expect(price("s1").props.value).toBe("12.50");
      expect(
        within(card("s1")).getByRole("button", { name: "Approve" }).props
          .accessibilityState.disabled,
      ).toBe(false);
    }
  });

  it("D2: 55000 refreshes the badge", async () => {
    server.rows = [sub("s1")];
    server.rpc = [sqlstate("55000")];
    await mountApprovals();
    const before = api.count.mock.calls.length;
    await approve();
    expect(api.count.mock.calls.length).toBeGreaterThan(before);
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])(
    "D2: %s keeps the row and price, reports, enables the buttons",
    async (_n, make) => {
      server.rows = [sub("s1")];
      server.rpc = [make()];
      await mountApprovals();
      await approve();
      // reportError shows the offline view; the provider's check brings the screen back.
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
      expect(
        screen.getByText("No answer from the server. Try again."),
      ).toBeTruthy();
      expect(price("s1").props.value).toBe("12.50");
      expect(
        within(card("s1")).getByRole("button", { name: "Approve" }).props
          .accessibilityState.disabled,
      ).toBe(false);
    },
  );

  it("D3: after offline, Approve again works and the row is removed (2 requests)", async () => {
    server.rows = [sub("s1")];
    server.rpc = [offline(), { status: 200 }];
    await mountApprovals();
    await approve();
    await advance(5000);
    await press("Approve", within(card("s1")));
    await settle();
    expect(rpcCalls()).toHaveLength(2);
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(screen.getByText("Approved Tomato Paste at GHS 12.50")).toBeTruthy();
  });

  it("D3: pressing again after a call that worked answers 55000 and removes the row", async () => {
    server.rows = [sub("s1")];
    server.rpc = [offline(), sqlstate("55000")];
    await mountApprovals();
    await approve();
    await advance(5000);
    await press("Approve", within(card("s1")));
    await settle();
    expect(screen.getByText("Already actioned")).toBeTruthy();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });

  it("D4: the typed price and an open reject box survive the offline view", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await type("s1", "15.25");
    await press("Reject", within(card("s1")));
    await fireEvent.changeText(
      within(card("s1")).getByLabelText("Reason for rejecting"),
      "Blurry",
    );
    server.queueError = offline();
    await advance(APPROVALS_POLL_MS);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    server.queueError = null;
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(price("s1").props.value).toBe("15.25");
    expect(
      within(card("s1")).getByLabelText("Reason for rejecting").props.value,
    ).toBe("Blurry");
  });
});

// ---- E. reject -------------------------------------------------------------

describe("E. reject", () => {
  const open = async (id = "s1") => {
    await press("Reject", within(card(id)));
  };
  const reason = (text: string, id = "s1") =>
    fireEvent.changeText(
      within(card(id)).getByLabelText("Reason for rejecting"),
      text,
    );
  const confirm = async (id = "s1") => {
    await press("Confirm reject", within(card(id)));
    await settle();
  };

  it("E1: Reject opens the field; empty and spaces show `Enter a reason` and send nothing", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(
      within(card("s1")).queryByLabelText("Reason for rejecting"),
    ).toBeNull();
    await open();
    await confirm();
    expect(within(card("s1")).getByText("Enter a reason")).toBeTruthy();
    await reason("   ");
    await confirm();
    expect(within(card("s1")).getByText("Enter a reason")).toBeTruthy();
    expect(rpcCalls()).toHaveLength(0);
  });

  it("E1: Cancel closes the box and clears the text", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await open();
    await reason("Blurry");
    await press("Cancel", within(card("s1")));
    expect(
      within(card("s1")).queryByLabelText("Reason for rejecting"),
    ).toBeNull();
    await open();
    expect(
      within(card("s1")).getByLabelText("Reason for rejecting").props.value,
    ).toBe("");
  });

  it("E2: the field is capped at 500 and 500 characters are sent", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await open();
    const field = within(card("s1")).getByLabelText("Reason for rejecting");
    expect(field.props.maxLength).toBe(REJECT_REASON_MAX);
    expect(field.props.multiline).toBe(true);
    await reason("x".repeat(500));
    await confirm();
    expect((rpcCalls()[0]!.body as { reason: string }).reason).toHaveLength(
      500,
    );
  });

  it("E3: sends the trimmed reason, removes the row, shows the result, refreshes the badge", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    const before = api.count.mock.calls.length;
    await open();
    await reason("  Blurry photo  ");
    await confirm();
    expect(rpcCalls()[0]).toMatchObject({
      method: "POST",
      path: "rpc/reject_submission",
    });
    expect(JSON.stringify(rpcCalls()[0]!.body)).toBe(
      '{"submission_id":"s1","reason":"Blurry photo"}',
    );
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(screen.getByText("Rejected Tomato Paste")).toBeTruthy();
    expect(api.count.mock.calls.length).toBeGreaterThan(before);
  });

  it("E4: 55000 removes the row with `Already actioned`", async () => {
    server.rows = [sub("s1")];
    server.rpc = [sqlstate("55000")];
    await mountApprovals();
    await open();
    await reason("x");
    await confirm();
    expect(screen.getByText("Already actioned")).toBeTruthy();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });

  it("E4: 22023 keeps the row with `Enter a reason`", async () => {
    server.rows = [sub("s1")];
    server.rpc = [sqlstate("22023")];
    await mountApprovals();
    await open();
    await reason("x");
    await confirm();
    expect(within(card("s1")).getByText("Enter a reason")).toBeTruthy();
  });

  it("E4: offline keeps the row and the reason text", async () => {
    server.rows = [sub("s1")];
    server.rpc = [offline()];
    await mountApprovals();
    await open();
    await reason("Blurry");
    await confirm();
    await advance(5000);
    expect(
      within(card("s1")).getByLabelText("Reason for rejecting").props.value,
    ).toBe("Blurry");
    expect(
      screen.getByText("No answer from the server. Try again."),
    ).toBeTruthy();
  });
});

// ---- F. double tap, concurrency --------------------------------------------

describe("F. double tap and concurrency", () => {
  it("F1: two presses of Approve in one act send one request; the card shows Approving...", async () => {
    server.rows = [sub("s1"), sub("s2")];
    await mountApprovals();
    let release!: () => void;
    server.holdRpc = new Promise((r) => (release = r));
    await type("s1", "12.50");
    const button = within(card("s1")).getByRole("button", { name: "Approve" });
    await act(async () => {
      await fireEvent.press(button);
      await fireEvent.press(button);
    });
    expect(rpcCalls()).toHaveLength(1);
    const c = within(card("s1"));
    expect(c.getByText("Approving...")).toBeTruthy();
    for (const b of c.getAllByRole("button"))
      expect(b.props.accessibilityState.disabled).toBe(true);
    // Other cards stay usable.
    expect(
      within(card("s2")).getByRole("button", { name: "Approve" }).props
        .accessibilityState.disabled,
    ).toBe(false);
    await act(async () => release());
    await settle();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });

  it("F1: two presses of Confirm reject send one request; the card shows Rejecting...", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await press("Reject", within(card("s1")));
    await fireEvent.changeText(
      within(card("s1")).getByLabelText("Reason for rejecting"),
      "Blurry",
    );
    let release!: () => void;
    server.holdRpc = new Promise((r) => (release = r));
    const confirm = within(card("s1")).getByRole("button", {
      name: "Confirm reject",
    });
    await act(async () => {
      await fireEvent.press(confirm);
      await fireEvent.press(confirm);
    });
    expect(rpcCalls()).toHaveLength(1);
    const c = within(card("s1"));
    expect(c.getByText("Rejecting...")).toBeTruthy();
    for (const b of c.getAllByRole("button"))
      expect(b.props.accessibilityState.disabled).toBe(true);
    await act(async () => release());
    await settle();
  });

  it("F2: a refresh that returns while an approve is in flight keeps the row", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    let release!: () => void;
    server.holdRpc = new Promise((r) => (release = r));
    await type("s1", "12.50");
    await press("Approve", within(card("s1")));
    // The server no longer lists the row (the call is still running).
    server.rows = [];
    await advance(APPROVALS_POLL_MS);
    expect(card("s1")).toBeTruthy();
    expect(within(card("s1")).getByText("Approving...")).toBeTruthy();
    expect(screen.queryByText(/Already actioned/)).toBeNull();
    await act(async () => release());
    await settle();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });

  it("F2: a refresh started before the approve succeeded cannot bring the row back", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    let releaseQueue!: () => void;
    server.holdQueue = new Promise((r) => (releaseQueue = r));
    await advance(APPROVALS_POLL_MS);
    // That refresh holds an answer that still lists s1.
    await type("s1", "12.50");
    await press("Approve", within(card("s1")));
    await settle();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    server.holdQueue = null;
    server.rows = [sub("s1")];
    await act(async () => releaseQueue());
    await settle();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });

  it("F3: a typed-into row that vanishes in a refresh shows `Already actioned: <item>`", async () => {
    server.rows = [sub("s1"), sub("s2")];
    await mountApprovals();
    await type("s1", "12");
    server.rows = [sub("s2")];
    await advance(APPROVALS_POLL_MS);
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(screen.getByText("Already actioned: Tomato Paste")).toBeTruthy();
  });

  it("F3: a row without a draft that vanishes shows no message", async () => {
    server.rows = [sub("s1"), sub("s2")];
    await mountApprovals();
    server.rows = [sub("s2")];
    await advance(APPROVALS_POLL_MS);
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(screen.queryByText(/Already actioned/)).toBeNull();
  });

  it("F3: an open reject box counts as a draft", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await press("Reject", within(card("s1")));
    server.rows = [];
    await advance(APPROVALS_POLL_MS);
    expect(screen.getByText("Already actioned: Tomato Paste")).toBeTruthy();
  });
});

// ---- G. refresh ------------------------------------------------------------

describe("G. refresh", () => {
  it("G1: a row added on the server appears and one removed disappears within a poll", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    server.rows = [sub("s1"), sub("s2")];
    await advance(APPROVALS_POLL_MS - 1);
    expect(screen.queryByTestId("approval-s2")).toBeNull();
    await advance(1);
    expect(card("s2")).toBeTruthy();
    expect(screen.getByText("2 waiting")).toBeTruthy();
    server.rows = [sub("s2")];
    await advance(APPROVALS_POLL_MS);
    expect(screen.queryByTestId("approval-s1")).toBeNull();
    expect(screen.getByText("1 waiting")).toBeTruthy();
  });

  it("G1: the next refresh starts 10 s after the previous one finished, never in flight", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(queueCalls()).toBe(1);
    await advance(APPROVALS_POLL_MS - 1);
    expect(queueCalls()).toBe(1);
    let release!: () => void;
    server.holdQueue = new Promise((r) => (release = r));
    await advance(1);
    expect(queueCalls()).toBe(2);
    await advance(60_000);
    expect(queueCalls()).toBe(2);
    server.holdQueue = null;
    await act(async () => release());
    await advance(APPROVALS_POLL_MS - 1);
    expect(queueCalls()).toBe(2);
    await advance(1);
    expect(queueCalls()).toBe(3);
  });

  it("G2: a flag added on the server shows on a row already on screen", async () => {
    server.rows = [makola("m1")];
    await mountApprovals();
    expect(screen.queryByText(/Suspect photo/)).toBeNull();
    server.flags = [
      { reference_id: "m1", details: { reasons: ["duplicate_hash"] } },
    ];
    await advance(APPROVALS_POLL_MS);
    expect(
      screen.getByText("Suspect photo: same photo as an earlier submission"),
    ).toBeTruthy();
  });

  it("G3: Updated HH:mm:ss after each success; a server failure keeps the list and says so; the next success clears it", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    expect(screen.getByText("Updated 14:05:09")).toBeTruthy();
    expect(screen.queryByText(/Could not refresh/)).toBeNull();
    server.queueError = new AdminApiError("server");
    await advance(APPROVALS_POLL_MS);
    expect(
      screen.getByText("Could not refresh. Showing the list from 14:05:09."),
    ).toBeTruthy();
    expect(card("s1")).toBeTruthy();
    server.queueError = null;
    await advance(APPROVALS_POLL_MS);
    expect(screen.queryByText(/Could not refresh/)).toBeNull();
    expect(screen.getByText("Updated 14:05:29")).toBeTruthy();
  });

  it.each([
    ["offline", offline],
    ["timeout", timeout],
  ])(
    "G4: a %s refresh shows the offline view, and the queue returns and refreshes at once",
    async (_n, make) => {
      server.rows = [sub("s1")];
      await mountApprovals();
      server.queueError = make();
      await advance(APPROVALS_POLL_MS);
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      expect(screen.queryByText(/Could not refresh/)).toBeNull();
      server.queueError = null;
      server.rows = [sub("s1"), sub("s2")];
      const before = queueCalls();
      await advance(5000);
      expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
      expect(queueCalls()).toBe(before + 1);
      expect(card("s2")).toBeTruthy();
    },
  );

  it("G5: no refresh while the screen is not focused; one at once on focus", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await act(async () => router.push("/admin/items"));
    await settle();
    const before = queueCalls();
    await advance(60_000);
    expect(queueCalls()).toBe(before);
    await act(async () => router.back());
    await settle();
    expect(queueCalls()).toBe(before + 1);
  });

  it("G5: no refresh while the app is in the background; one at once on return", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    await appState("background");
    const before = queueCalls();
    await advance(60_000);
    expect(queueCalls()).toBe(before);
    await appState("active");
    await settle();
    expect(queueCalls()).toBe(before + 1);
  });

  it("G6: a failing flags request keeps the previous list and shows the message", async () => {
    server.rows = [sub("s1")];
    await mountApprovals();
    server.rows = [sub("s1"), sub("s2")];
    server.flagsError = new AdminApiError("server");
    await advance(APPROVALS_POLL_MS);
    expect(screen.queryByTestId("approval-s2")).toBeNull();
    expect(card("s1")).toBeTruthy();
    expect(
      screen.getByText("Could not refresh. Showing the list from 14:05:09."),
    ).toBeTruthy();
  });

  it("G6: a failing flags request on the first load is a failed load", async () => {
    server.rows = [sub("s1")];
    server.flagsError = new AdminApiError("server");
    await mountApprovals();
    expect(screen.getByText("Could not load submissions")).toBeTruthy();
    expect(screen.queryByTestId("approval-s1")).toBeNull();
  });
});

// ---- H. access, accessibility, privacy -------------------------------------

describe("H. access, accessibility, privacy", () => {
  it.each([
    ["buyer", ACCOUNTS.buyer, "/intake"],
    ["cashier", ACCOUNTS.cashier, "/pos"],
  ])(
    "H1: a %s opening /admin/approvals goes home and reads no submissions",
    async (_n, account, home) => {
      await mount(account);
      expect(screen).toHavePathname(home);
      expect(
        api.requests.filter((r) => r.path.startsWith("purchase_submissions")),
      ).toHaveLength(0);
      expect(api.requests).toHaveLength(0);
    },
  );

  it("H2: controls are at least 48 high, labelled, with alert and live regions", async () => {
    server.rows = [sub("s1")];
    server.flags = [{ reference_id: "s1", details: { reasons: ["x"] } }];
    await mountApprovals();
    await type("s1", "10");
    await press("Reject", within(card("s1")));
    const heightOf = (el: { props: { style?: unknown } }) => {
      const flat = Object.assign(
        {},
        ...[el.props.style].flat(Infinity).filter(Boolean),
      ) as { minHeight?: number; height?: number };
      return flat.minHeight ?? flat.height ?? 0;
    };
    const c = within(card("s1"));
    for (const b of c.getAllByRole("button"))
      expect(heightOf(b)).toBeGreaterThanOrEqual(48);
    expect(
      heightOf(c.getByLabelText("Selling price (GHS)")),
    ).toBeGreaterThanOrEqual(48);
    expect(
      heightOf(c.getByLabelText("Reason for rejecting")),
    ).toBeGreaterThanOrEqual(48);
    expect(
      c.getByText("Suspect photo: unknown reason (x)").props.accessibilityRole,
    ).toBe("alert");
    expect(
      c.getByText(/^Warning: this price is below/).props.accessibilityRole,
    ).toBe("alert");
    // Fonts scale.
    expect(JSON.stringify(screen.toJSON())).not.toContain("allowFontScaling");
    // The result message is in a live region.
    await press("Cancel", c);
    await press("Approve", c);
    await settle();
    const result = screen.getByText("Approved Tomato Paste at GHS 10.00");
    expect(result.parent?.parent?.props.accessibilityLiveRegion).toBe("polite");
  });

  it("H3: nothing sensitive reaches the console in a whole flow", async () => {
    const logs: string[] = [];
    for (const k of ["log", "warn", "error"] as const)
      jest.spyOn(console, k).mockImplementation((...a: unknown[]) => {
        logs.push(a.map(String).join(" "));
      });
    server.rows = [makola("m1"), sub("s2"), sub("s3")];
    server.rpc = [offline(), sqlstate("55000"), sqlstate("42501")];
    api.signError = new AdminApiError("server");
    await mountApprovals();
    api.signError = null;
    await press("Retry");
    await settle();
    await fireEvent(screen.getByTestId("photo-thumb"), "error");
    await press("Retry");
    await settle();
    await type("m1", "19.99");
    await press("Approve", within(card("m1")));
    await settle();
    await advance(5000);
    await press("Approve", within(card("m1")));
    await settle();
    await type("s2", "7.77");
    await press("Approve", within(card("s2")));
    await settle();
    await press("Reject", within(card("s3")));
    await fireEvent.changeText(
      within(card("s3")).getByLabelText("Reason for rejecting"),
      "secret reason text",
    );
    await press("Confirm reject", within(card("s3")));
    await settle();
    const all = logs.join("\n");
    for (const s of [
      "signed.test",
      "19.99",
      "1999",
      "7.77",
      "secret reason",
      BUYER,
      "3f9a1c2e",
    ])
      expect(all).not.toContain(s);
  });
});
