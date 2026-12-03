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
const CASHIER_A = "aaaaaaaa-1111-4222-8333-444455556666";
const CASHIER_B = "bbbbbbbb-1111-4222-8333-444455556666";

type Row = Record<string, unknown> & { id: string };

const at = (day: number, h = 0, m = 0) =>
  new Date(Date.UTC(2026, 10, day, h, m, 0)).toISOString();

/** A closed shift with no variance; `o` overrides any column. */
const shift = (n: number, o: object = {}) =>
  ({
    id: uid(n),
    cashier_id: CASHIER_A,
    opened_at: at(10, 8, n),
    closed_at: at(10, 16, n),
    opening_float: 5000,
    expected_cash: 25000,
    counted_cash: 25000,
    cash_variance: 0,
    card_total: 12000,
    mobile_money_total: 8000,
    recalculated_at: null,
    ...o,
  }) as Row;

const sale = (n: number, shiftId: string, o: object = {}) =>
  ({
    id: uid(2000 + n),
    shift_id: shiftId,
    device_time: at(10, 9, n),
    payment_method: "cash",
    payment_reference: null,
    sale_lines: [
      {
        id: uid(3000 + n),
        quantity: 2,
        charged_unit_price: 500,
        items: { name: "Bolt" },
      },
    ],
    ...o,
  }) as Row;

const refund = (n: number, cashier: string, time: string, o: object = {}) =>
  ({
    id: uid(4000 + n),
    cashier_id: cashier,
    device_time: time,
    quantity: 3,
    refund_method: "card",
    reason: "Broken",
    sale_lines: { charged_unit_price: 700, items: { name: "Nut" } },
    ...o,
  }) as Row;

interface Server {
  shifts: Row[];
  sales: Row[];
  refunds: Row[];
  cashiers: string[];
  /** Errors by table name, thrown by the next matching read. */
  errors: Record<string, AdminApiError | undefined>;
  /** A read whose path matches waits for the promise. */
  holds: Array<{ match: RegExp; promise: Promise<void> }>;
  /** Reads of the `shifts` table (always refused). */
  shiftsReads: string[];
  /** Answer body of `POST rpc/recalculate_shift`; a string is sent as is. */
  recalc: unknown;
  /** Bodies of every recalculate_shift request. */
  recalcBodies: unknown[];
}

const response = (body: unknown): AdminResponse => ({
  status: 200,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

const params = (path: string, name: string) =>
  [...path.matchAll(new RegExp(`[?&]${name}=([^&]*)`, "g"))].map((m) =>
    decodeURIComponent(m[1]!),
  );
const first = (path: string, name: string) => params(path, name)[0];
const ms = (iso: string) => Date.parse(iso);

function serve(api: FakeAdminApi): Server {
  const server: Server = {
    shifts: [],
    sales: [],
    refunds: [],
    cashiers: [],
    errors: {},
    holds: [],
    shiftsReads: [],
    recalc: undefined,
    recalcBodies: [],
  };
  api.request.mockImplementation(
    async (method: string, path: string, opts?: { body?: unknown }) => {
      api.requests.push({ method, path, headers: {}, body: opts?.body });
      const table = path.split("?")[0]!;
      // No API role can read the shifts table: a wrong table fails the test.
      if (table === "shifts" || /[(,]shifts\(/.test(path)) {
        server.shiftsReads.push(path);
        throw new AdminApiError("forbidden", undefined, { status: 403 });
      }
      for (const h of server.holds) if (h.match.test(path)) await h.promise;
      const err = server.errors[table];
      if (err) throw err;
      if (table === "rpc/recalculate_shift") {
        server.recalcBodies.push(opts?.body);
        const r = server.recalc;
        return typeof r === "string"
          ? { ...response(null), text: async () => r }
          : response(r);
      }
      const limit = Number(first(path, "limit"));
      const offset = Number(first(path, "offset") ?? 0);
      switch (table) {
        case "profiles":
          return response(server.cashiers.map((id) => ({ id })));
        case "admin_shifts": {
          let rows = server.shifts.slice();
          const id = first(path, "id");
          if (id) return response(rows.filter((r) => `eq.${r.id}` === id));
          const cashier = first(path, "cashier_id");
          if (cashier)
            rows = rows.filter((r) => `eq.${r.cashier_id}` === cashier);
          const or = first(path, "or");
          if (or) {
            const m =
              /^\(opened_at\.gt\.(.+),and\(opened_at\.eq\.(.+),id\.gt\.(.+)\)\)$/.exec(
                or,
              )!;
            rows = rows.filter(
              (r) =>
                ms(r.opened_at as string) > ms(m[1]!) ||
                (ms(r.opened_at as string) === ms(m[2]!) && r.id > m[3]!),
            );
          }
          // `opened_at=gte.<time>` and `opened_at=lt.<time>` may come alone or together.
          for (const v of params(path, "opened_at")) {
            const t = ms(v.replace(/^[a-z]+\./, ""));
            rows = rows.filter((r) =>
              v.startsWith("gte.")
                ? ms(r.opened_at as string) >= t
                : ms(r.opened_at as string) < t,
            );
          }
          const asc = first(path, "order")!.startsWith("opened_at.asc");
          rows.sort((a, b) => {
            const d = ms(a.opened_at as string) - ms(b.opened_at as string);
            const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
            return (d !== 0 ? d : byId) * (asc ? 1 : -1);
          });
          return response(rows.slice(offset, offset + limit));
        }
        case "sales": {
          const sid = first(path, "shift_id")!.replace("eq.", "");
          return response(
            server.sales
              .filter((s) => s.shift_id === sid)
              .sort(
                (a, b) =>
                  ms(a.device_time as string) - ms(b.device_time as string),
              )
              .slice(offset, offset + limit),
          );
        }
        case "refunds": {
          const c = first(path, "cashier_id")!.replace("eq.", "");
          const bounds = params(path, "device_time");
          return response(
            server.refunds
              .filter((r) => r.cashier_id === c)
              .filter((r) =>
                bounds.every((b) => {
                  const t = ms(b.replace(/^[a-z]+\./, ""));
                  const v = ms(r.device_time as string);
                  return b.startsWith("gte.") ? v >= t : v < t;
                }),
              )
              .sort(
                (a, b) =>
                  ms(a.device_time as string) - ms(b.device_time as string),
              )
              .slice(offset, offset + limit),
          );
        }
        default:
          throw new AdminApiError("server");
      }
    },
  );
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
  server.cashiers = [CASHIER_A, CASHIER_B];
  setAdminApiForTests(api);
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation(() => ({ remove: () => {} }) as never);
});

afterEach(() => {
  // Whatever the screen did, it never read the shifts table.
  expect(server.shiftsReads).toEqual([]);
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

async function mount(url = "/admin/shifts") {
  const env = makeEnv();
  seedStore(env.store, ACCOUNTS.admin);
  env.client.profileOverride = ACCOUNTS.admin.profile;
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: url });
  await settle();
}

const row = (n: number) => within(screen.getByTestId(`shift-${uid(n)}`));
const rowIds = () =>
  screen.queryAllByTestId(/^shift-0/).map((c) => c.props.testID as string);
const idsOf = (...ns: number[]) => ns.map((n) => `shift-${uid(n)}`);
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
const typeDate = async (label: "From" | "To", value: string) => {
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(label), value);
  });
  await settle();
};
/** Offline for real: the badge probe fails too, so it cannot say online again. */
const lose = (table: string, e: AdminApiError) => {
  server.errors[table] = e;
  api.pending = e;
  api.flags = e;
};
const regain = (table: string) => {
  server.errors[table] = undefined;
  api.pending = 0;
  api.flags = 0;
};
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
};

// ---- list ------------------------------------------------------------------

describe("shift list", () => {
  it("reads the admin_shifts view, newest opening first, ties by id", async () => {
    server.shifts = [
      shift(1, { opened_at: at(10, 8) }),
      shift(3, { opened_at: at(12, 8) }),
      shift(2, { opened_at: at(10, 8) }),
    ];
    await mount();
    expect(rowIds()).toEqual(idsOf(3, 2, 1));
    const read = api.requests.find((r) => r.path.startsWith("admin_shifts?"))!;
    expect(read.path).toContain(
      "&order=opened_at.desc,id.desc&limit=20&offset=0",
    );
    expect(screen.getByRole("header", { name: "Shifts" })).toBeTruthy();
  });

  it("a closed shift with a shortage shows every field, with words and a highlight", async () => {
    server.shifts = [
      shift(1, {
        counted_cash: 24000,
        cash_variance: -1000,
        opening_float: 5000,
        expected_cash: 25000,
        card_total: 12345,
        mobile_money_total: 8000,
      }),
    ];
    await mount();
    const r = row(1);
    expect(r.getByText("Cashier aaaaaaaa")).toBeTruthy();
    expect(r.getByText("10 Nov 2026, 08:01")).toBeTruthy();
    expect(r.getByText("10 Nov 2026, 16:01")).toBeTruthy();
    expect(r.getByText("GHS 50.00")).toBeTruthy();
    expect(r.getByText("GHS 250.00")).toBeTruthy();
    expect(r.getByText("GHS 240.00")).toBeTruthy();
    expect(r.getByText("GHS 10.00 short")).toBeTruthy();
    expect(r.getByText("GHS 123.45")).toBeTruthy();
    expect(r.getByText("GHS 80.00")).toBeTruthy();
    const style = screen.getByTestId(`shift-${uid(1)}`).props.style;
    expect(JSON.stringify(style)).toContain("backgroundColor");
  });

  it("a surplus reads over", async () => {
    server.shifts = [shift(1, { counted_cash: 26000, cash_variance: 1000 })];
    await mount();
    expect(row(1).getByText("GHS 10.00 over")).toBeTruthy();
  });

  it("variance 0 reads No variance and has no highlight", async () => {
    server.shifts = [shift(1)];
    await mount();
    expect(row(1).getByText("No variance")).toBeTruthy();
    expect(
      JSON.stringify(screen.getByTestId(`shift-${uid(1)}`).props.style),
    ).not.toContain("backgroundColor");
  });

  it("an open shift shows Open and only the opening float", async () => {
    server.shifts = [
      shift(1, {
        closed_at: null,
        expected_cash: null,
        counted_cash: null,
        cash_variance: null,
        card_total: null,
        mobile_money_total: null,
      }),
    ];
    await mount();
    const r = row(1);
    expect(r.getByText("Open")).toBeTruthy();
    expect(r.getByText("GHS 50.00")).toBeTruthy();
    for (const label of [
      "Closed",
      "Expected cash",
      "Counted cash",
      "Variance",
      "Card total",
      "Mobile Money total",
    ])
      expect(r.queryByText(label)).toBeNull();
    expect(r.queryByText("Details unavailable")).toBeNull();
    expect(
      JSON.stringify(screen.getByTestId(`shift-${uid(1)}`).props.style),
    ).not.toContain("backgroundColor");
  });

  it("Updated after close shows only when recalculated_at is set", async () => {
    server.shifts = [shift(2, { recalculated_at: at(11, 1) }), shift(1)];
    await mount();
    expect(row(2).getByText("Updated after close")).toBeTruthy();
    expect(row(1).queryByText("Updated after close")).toBeNull();
  });

  it("loading, then no shifts found", async () => {
    const g = gate();
    server.holds.push({ match: /^admin_shifts/, promise: g.promise });
    await mount();
    expect(screen.getByText("Loading shifts...")).toBeTruthy();
    await act(async () => g.release());
    await settle();
    expect(screen.getByText("no shifts found")).toBeTruthy();
  });

  it("a failed first load shows the error and Retry loads again", async () => {
    server.shifts = [shift(1)];
    server.errors.admin_shifts = new AdminApiError("server");
    await mount();
    expect(screen.getByText("Could not load shifts")).toBeTruthy();
    server.errors.admin_shifts = undefined;
    await press("Retry");
    expect(rowIds()).toEqual(idsOf(1));
    expect(screen.queryByText("Could not load shifts")).toBeNull();
  });

  it("pages of 20: Load more only when more exist, and a failure keeps the rows", async () => {
    server.shifts = Array.from({ length: 25 }, (_, i) =>
      shift(i + 1, { opened_at: at(1, 0, i) }),
    );
    await mount();
    expect(rowIds()).toHaveLength(20);
    expect(rowIds()[0]).toBe(`shift-${uid(25)}`);
    server.errors.admin_shifts = new AdminApiError("server");
    await press("Load more");
    expect(screen.getByText("Could not load more shifts")).toBeTruthy();
    expect(rowIds()).toHaveLength(20);
    server.errors.admin_shifts = undefined;
    await press("Load more");
    expect(rowIds()).toHaveLength(25);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText("Could not load more shifts")).toBeNull();
    expect(api.requests.at(-1)!.path).toContain("&limit=20&offset=20");
  });

  it("exactly 20 shifts shows Load more, and an empty next page removes it", async () => {
    server.shifts = Array.from({ length: 20 }, (_, i) =>
      shift(i + 1, { opened_at: at(1, 0, i) }),
    );
    await mount();
    await press("Load more");
    expect(rowIds()).toHaveLength(20);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("a malformed value shows Details unavailable for that value only", async () => {
    server.shifts = [
      shift(2, { counted_cash: "abc", opened_at: "garbage" }),
      shift(1, { cash_variance: -500 }),
    ];
    await mount();
    expect(rowIds()).toEqual(idsOf(2, 1));
    const bad = row(2);
    expect(bad.getAllByText("Details unavailable")).toHaveLength(2);
    expect(bad.getByText("Cashier aaaaaaaa")).toBeTruthy();
    expect(bad.getByText("GHS 250.00")).toBeTruthy();
    expect(row(1).queryByText("Details unavailable")).toBeNull();
    expect(row(1).getByText("GHS 5.00 short")).toBeTruthy();
  });

  it("the screen has no button that edits a shift", async () => {
    server.shifts = [shift(1)];
    await mount();
    const names = screen
      .getAllByRole("button")
      .map((b) => b.props.accessibilityLabel as string);
    expect(names.filter((n) => /edit|recalculate|save|count/i.test(n))).toEqual(
      [],
    );
  });
});

// ---- filters ---------------------------------------------------------------

describe("filters", () => {
  it("lists every cashier plus All cashiers, and a choice narrows the list", async () => {
    server.shifts = [
      shift(1),
      shift(2, { cashier_id: CASHIER_B, opened_at: at(10, 9) }),
    ];
    await mount();
    expect(
      api.requests.find((r) => r.path.startsWith("profiles?"))!.path,
    ).toContain("role=eq.cashier");
    expect(
      screen.getByRole("radio", { name: "All cashiers", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "Cashier aaaaaaaa" }),
    ).toBeTruthy();
    await choose("Cashier bbbbbbbb");
    expect(rowIds()).toEqual(idsOf(2));
    await choose("All cashiers");
    expect(rowIds()).toEqual(idsOf(2, 1));
  });

  it("no match shows no shifts found", async () => {
    server.shifts = [shift(1)];
    await mount();
    await choose("Cashier bbbbbbbb");
    expect(screen.getByText("no shifts found")).toBeTruthy();
  });

  it("the end date is inclusive: 23:30 on To is shown, 00:00 the next day is not", async () => {
    server.shifts = [
      shift(1, { opened_at: "2026-11-09T23:59:59Z" }),
      shift(2, { opened_at: "2026-11-10T00:00:00Z" }),
      shift(3, { opened_at: "2026-11-12T23:30:00Z" }),
      shift(4, { opened_at: "2026-11-13T00:00:00Z" }),
    ];
    await mount();
    await typeDate("From", "2026-11-10");
    await typeDate("To", "2026-11-12");
    expect(rowIds()).toEqual(idsOf(3, 2));
  });

  it("From alone is from that day on, To alone is up to that day", async () => {
    server.shifts = [
      shift(1, { opened_at: "2026-11-09T23:59:59Z" }),
      shift(2, { opened_at: "2026-11-10T00:00:00Z" }),
      shift(3, { opened_at: "2026-11-11T05:00:00Z" }),
    ];
    await mount();
    await typeDate("From", "2026-11-10");
    expect(rowIds()).toEqual(idsOf(3, 2));
    await typeDate("From", "");
    await typeDate("To", "2026-11-10");
    expect(rowIds()).toEqual(idsOf(2, 1));
  });

  it("a date that is not a real day shows a message and keeps the list", async () => {
    server.shifts = [shift(1), shift(2, { opened_at: at(12, 8) })];
    await mount();
    await typeDate("From", "2026-11-11");
    expect(rowIds()).toEqual(idsOf(2));
    const before = api.requests.length;
    for (const bad of ["2026-02-30", "16/11/2026"]) {
      await typeDate("From", bad);
      expect(screen.getByText("Enter the date as YYYY-MM-DD")).toBeTruthy();
      expect(rowIds()).toEqual(idsOf(2));
    }
    expect(api.requests.length).toBe(before);
    await typeDate("From", "2026-11-11");
    expect(screen.queryByText("Enter the date as YYYY-MM-DD")).toBeNull();
    await typeDate("To", "2026-02-30");
    expect(screen.getByText("Enter the date as YYYY-MM-DD")).toBeTruthy();
  });

  it("an end before the start shows a message and keeps the list", async () => {
    server.shifts = [shift(1), shift(2, { opened_at: at(12, 8) })];
    await mount();
    await typeDate("From", "2026-11-12");
    expect(rowIds()).toEqual(idsOf(2));
    const before = api.requests.length;
    await typeDate("To", "2026-11-11");
    expect(
      screen.getByText("The end date is before the start date"),
    ).toBeTruthy();
    expect(rowIds()).toEqual(idsOf(2));
    expect(api.requests.length).toBe(before);
    await typeDate("To", "2026-11-12");
    expect(
      screen.queryByText("The end date is before the start date"),
    ).toBeNull();
  });

  it("Clear filters is disabled until a filter is set, then restores the full list", async () => {
    server.shifts = [
      shift(1),
      shift(2, { cashier_id: CASHIER_B, opened_at: at(12, 8) }),
    ];
    await mount();
    expect(
      screen.getByRole("button", { name: "Clear filters" }).props
        .accessibilityState.disabled,
    ).toBe(true);
    await choose("Cashier aaaaaaaa");
    await typeDate("From", "2026-11-11");
    expect(rowIds()).toEqual([]);
    await press("Clear filters");
    expect(rowIds()).toEqual(idsOf(2, 1));
    expect(screen.getByLabelText("From").props.value).toBe("");
    expect(screen.getByLabelText("To").props.value).toBe("");
    expect(
      screen.getByRole("radio", { name: "All cashiers", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Clear filters" }).props
        .accessibilityState.disabled,
    ).toBe(true);
  });

  it("a filter change restarts at the first page", async () => {
    server.shifts = Array.from({ length: 25 }, (_, i) =>
      shift(i + 1, { opened_at: at(1, 0, i) }),
    );
    await mount();
    await press("Load more");
    expect(rowIds()).toHaveLength(25);
    await choose("Cashier aaaaaaaa");
    expect(rowIds()).toHaveLength(20);
    expect(api.requests.at(-1)!.path).toContain("&limit=20&offset=0");
  });

  it("a late answer for an old filter never replaces the current list", async () => {
    server.shifts = [
      shift(1),
      shift(2, { cashier_id: CASHIER_B, opened_at: at(12, 8) }),
    ];
    await mount();
    const g = gate();
    server.holds.push({
      match: /cashier_id=eq\.bbbbbbbb/,
      promise: g.promise,
    });
    await choose("Cashier bbbbbbbb");
    await choose("Cashier aaaaaaaa");
    expect(rowIds()).toEqual(idsOf(1));
    await act(async () => g.release());
    await settle();
    expect(rowIds()).toEqual(idsOf(1));
  });
});

// ---- offline ---------------------------------------------------------------

describe("offline", () => {
  it("an offline answer shows the message instead of the screen", async () => {
    server.shifts = [shift(1)];
    lose("admin_shifts", offline());
    await mount();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByTestId(`shift-${uid(1)}`)).toBeNull();
    regain("admin_shifts");
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(rowIds()).toEqual(idsOf(1));
  });

  it("a timeout is reported too", async () => {
    lose("admin_shifts", new AdminApiError("timeout"));
    await mount();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });
});

// ---- detail ----------------------------------------------------------------

describe("shift detail", () => {
  const open = async (n: number) => {
    await act(async () => {
      fireEvent.press(screen.getByTestId(`shift-${uid(n)}`));
    });
    await settle();
  };

  it("tapping a row opens the detail with the shift fields, sales and refunds, and Back returns", async () => {
    server.shifts = [shift(1, { cash_variance: -1000, counted_cash: 24000 })];
    server.sales = [
      sale(1, uid(1), {
        payment_reference: "REF-9",
        payment_method: "mobile_money",
      }),
    ];
    server.refunds = [refund(1, CASHIER_A, at(10, 10))];
    await mount();
    await open(1);
    const d = within(screen.getByTestId("shift-detail"));
    expect(d.getByText("Cashier aaaaaaaa")).toBeTruthy();
    expect(d.getByText("GHS 10.00 short")).toBeTruthy();
    expect(screen.getByText("Sales")).toBeTruthy();
    expect(screen.getByText("Refunds")).toBeTruthy();
    const s = within(screen.getByTestId(`sale-${uid(2001)}`));
    expect(s.getByText("10 Nov 2026, 09:01")).toBeTruthy();
    expect(s.getByText("mobile money")).toBeTruthy();
    expect(s.getByText("REF-9")).toBeTruthy();
    expect(s.getByText("Bolt x 2 at GHS 5.00 = GHS 10.00")).toBeTruthy();
    const r = within(screen.getByTestId(`refund-${uid(4001)}`));
    expect(r.getByText("10 Nov 2026, 10:00")).toBeTruthy();
    expect(r.getByText("Nut")).toBeTruthy();
    expect(r.getByText("3")).toBeTruthy();
    expect(r.getByText("card")).toBeTruthy();
    expect(r.getByText("Broken")).toBeTruthy();
    expect(r.getByText("GHS 21.00")).toBeTruthy();
    expect(r.queryByText("Payment reference")).toBeNull();
    expect(api.requests.some((q) => q.path.startsWith("sales?"))).toBe(true);
    expect(
      api.requests.find((q) => q.path.startsWith("sales?"))!.path,
    ).toContain("sale_lines(id,quantity,charged_unit_price,items(name))");
    await press("Back");
    expect(screen.getByRole("header", { name: "Shifts" })).toBeTruthy();
  });

  it("a sale shows without a reference when it has none", async () => {
    server.shifts = [shift(1)];
    server.sales = [sale(1, uid(1))];
    await mount(`/admin/shifts/${uid(1)}`);
    expect(
      within(screen.getByTestId(`sale-${uid(2001)}`)).queryByText(
        "Payment reference",
      ),
    ).toBeNull();
  });

  it("an open shift in the detail shows Open and the float only", async () => {
    server.shifts = [shift(1, { closed_at: null, cash_variance: null })];
    await mount(`/admin/shifts/${uid(1)}`);
    const d = within(screen.getByTestId("shift-detail"));
    expect(d.getByText("Open")).toBeTruthy();
    expect(d.queryByText("Variance")).toBeNull();
  });

  it("a sale whose lines have not synced shows Lines not received yet", async () => {
    server.shifts = [shift(1)];
    server.sales = [sale(1, uid(1), { sale_lines: [] }), sale(2, uid(1))];
    await mount(`/admin/shifts/${uid(1)}`);
    const s = within(screen.getByTestId(`sale-${uid(2001)}`));
    expect(s.getByText("Lines not received yet")).toBeTruthy();
    expect(s.getByText("cash")).toBeTruthy();
    expect(screen.getByTestId(`sale-${uid(2002)}`)).toBeTruthy();
  });

  it("a sale that synced after the shift closed still belongs by shift_id", async () => {
    server.shifts = [shift(1)];
    server.sales = [
      sale(1, uid(1), { device_time: at(10, 23, 0) }),
      sale(2, uid(99)),
    ];
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByTestId(`sale-${uid(2001)}`)).toBeTruthy();
    expect(screen.queryByTestId(`sale-${uid(2002)}`)).toBeNull();
  });

  it("refunds belong by the cashier's shift window, not to a later shift or another cashier", async () => {
    server.shifts = [
      shift(1, { opened_at: at(10, 8) }),
      shift(2, { opened_at: at(10, 18) }),
      shift(3, { cashier_id: CASHIER_B, opened_at: at(10, 12) }),
    ];
    server.refunds = [
      refund(0, CASHIER_A, at(10, 7)),
      refund(1, CASHIER_A, at(10, 8)),
      refund(2, CASHIER_A, at(10, 17, 59)),
      refund(3, CASHIER_A, at(10, 18)),
      refund(4, CASHIER_B, at(10, 12)),
    ];
    await mount(`/admin/shifts/${uid(1)}`);
    expect(
      screen.queryAllByTestId(/^refund-/).map((r) => r.props.testID),
    ).toEqual([`refund-${uid(4001)}`, `refund-${uid(4002)}`]);
  });

  it("the later shift shows its own refund and the last shift has no upper bound", async () => {
    server.shifts = [
      shift(1, { opened_at: at(10, 8) }),
      shift(2, { opened_at: at(10, 18) }),
    ];
    server.refunds = [
      refund(1, CASHIER_A, at(10, 9)),
      refund(3, CASHIER_A, at(10, 18)),
      refund(4, CASHIER_A, at(12, 1)),
    ];
    await mount(`/admin/shifts/${uid(2)}`);
    expect(
      screen.queryAllByTestId(/^refund-/).map((r) => r.props.testID),
    ).toEqual([`refund-${uid(4003)}`, `refund-${uid(4004)}`]);
  });

  it("the smaller id of two shifts with the same opened time gets no refund", async () => {
    server.shifts = [
      shift(1, { opened_at: at(10, 8) }),
      shift(2, { opened_at: at(10, 8) }),
    ];
    server.refunds = [refund(1, CASHIER_A, at(10, 8))];
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText("No refunds")).toBeTruthy();
  });

  it("the larger id of two shifts with the same opened time gets that refund", async () => {
    server.shifts = [
      shift(1, { opened_at: at(10, 8) }),
      shift(2, { opened_at: at(10, 8) }),
    ];
    server.refunds = [refund(1, CASHIER_A, at(10, 8))];
    await mount(`/admin/shifts/${uid(2)}`);
    expect(screen.getByTestId(`refund-${uid(4001)}`)).toBeTruthy();
  });

  it("No sales and No refunds", async () => {
    server.shifts = [shift(1)];
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText("No sales")).toBeTruthy();
    expect(screen.getByText("No refunds")).toBeTruthy();
  });

  it("sales are oldest first, 50 at a time, with Load more and its failure text", async () => {
    server.shifts = [shift(1)];
    server.sales = Array.from({ length: 60 }, (_, i) =>
      sale(i + 1, uid(1), {
        device_time: new Date(Date.UTC(2026, 10, 10, 9, 0, i)).toISOString(),
      }),
    );
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.queryAllByTestId(/^sale-/)).toHaveLength(50);
    expect(screen.queryAllByTestId(/^sale-/)[0]!.props.testID).toBe(
      `sale-${uid(2001)}`,
    );
    server.errors.sales = new AdminApiError("server");
    await press("Load more");
    expect(screen.getByText("Could not load more sales")).toBeTruthy();
    expect(screen.queryAllByTestId(/^sale-/)).toHaveLength(50);
    server.errors.sales = undefined;
    await press("Load more");
    expect(screen.queryAllByTestId(/^sale-/)).toHaveLength(60);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("an id that is not a UUID shows not found and sends no request", async () => {
    await mount("/admin/shifts/not-a-uuid");
    expect(screen.getByText("This shift could not be found")).toBeTruthy();
    expect(
      api.requests.filter((r) => r.path.startsWith("admin_shifts")),
    ).toEqual([]);
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("an unknown id shows not found", async () => {
    await mount(`/admin/shifts/${uid(77)}`);
    expect(screen.getByText("This shift could not be found")).toBeTruthy();
  });

  it("a failed sales section does not hide the shift or the refunds, and Retry reloads it", async () => {
    server.shifts = [shift(1)];
    server.sales = [sale(1, uid(1))];
    server.refunds = [refund(1, CASHIER_A, at(10, 9))];
    server.errors.sales = new AdminApiError("server");
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText("Could not load sales")).toBeTruthy();
    expect(screen.getByTestId("shift-detail")).toBeTruthy();
    expect(screen.getByTestId(`refund-${uid(4001)}`)).toBeTruthy();
    server.errors.sales = undefined;
    const retries = screen.getAllByRole("button", { name: "Retry" });
    expect(retries).toHaveLength(1);
    await press("Retry");
    expect(screen.queryByText("Could not load sales")).toBeNull();
    expect(screen.getByTestId(`sale-${uid(2001)}`)).toBeTruthy();
  });

  it("a failed refunds section does not hide the sales", async () => {
    server.shifts = [shift(1)];
    server.sales = [sale(1, uid(1))];
    server.errors.refunds = new AdminApiError("server");
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText("Could not load refunds")).toBeTruthy();
    expect(screen.getByTestId(`sale-${uid(2001)}`)).toBeTruthy();
    expect(screen.getByTestId("shift-detail")).toBeTruthy();
  });

  it("offline while loading the detail shows the message", async () => {
    server.shifts = [shift(1)];
    lose("admin_shifts", offline());
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("offline while loading a section shows the message", async () => {
    server.shifts = [shift(1)];
    lose("sales", offline());
    await mount(`/admin/shifts/${uid(1)}`);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("the detail has no button that edits anything but the derived totals", async () => {
    server.shifts = [shift(1)];
    server.sales = [sale(1, uid(1))];
    await mount(`/admin/shifts/${uid(1)}`);
    const names = screen
      .getAllByRole("button")
      .map((b) => b.props.accessibilityLabel as string);
    // Recalculate only rewrites derived totals; nothing edits a sale, a refund or counted cash.
    expect(names).toEqual(["Back", "Recalculate"]);
  });
});

describe("recalculate", () => {
  const url = (n: number) => `/admin/shifts/${uid(n)}`;
  const totals = (o: object = {}) => ({
    expected_cash: 25700,
    cash_variance: -700,
    card_total: 13000,
    mobile_money_total: 9000,
    changed: true,
    ...o,
  });
  const same = totals({
    expected_cash: 25000,
    cash_variance: 0,
    card_total: 12000,
    mobile_money_total: 8000,
    changed: false,
  });
  const card = () => within(screen.getByTestId("shift-detail"));
  const salesReads = () =>
    api.requests.filter((r) => r.path.startsWith("sales?")).length;
  const refundsReads = () =>
    api.requests.filter((r) => r.path.startsWith("refunds?")).length;
  const rpcRequests = () =>
    api.requests.filter((r) => r.path.startsWith("rpc/"));
  const counts = () => api.count.mock.calls.length;
  const highlighted = () =>
    JSON.stringify(screen.getByTestId("shift-detail").props.style).includes(
      "backgroundColor",
    );
  const openFromList = async (n: number) => {
    await act(async () => {
      fireEvent.press(screen.getByTestId(`shift-${uid(n)}`));
    });
    await settle();
  };

  it("changed: shows the new totals, Totals updated, the note, and reloads the lists and the flags count", async () => {
    server.shifts = [shift(1, { counted_cash: 25000 })];
    server.sales = [sale(1, uid(1))];
    server.recalc = [totals()];
    await mount(url(1));
    expect(card().queryByText("Updated after close")).toBeNull();
    const before = [salesReads(), refundsReads(), counts()];
    await press("Recalculate");
    expect(rpcRequests()).toEqual([
      {
        method: "POST",
        path: "rpc/recalculate_shift",
        headers: {},
        body: { shift_id: uid(1) },
      },
    ]);
    expect(card().getByText("GHS 257.00")).toBeTruthy();
    expect(card().getByText("GHS 7.00 short")).toBeTruthy();
    expect(card().getByText("GHS 130.00")).toBeTruthy();
    expect(card().getByText("GHS 90.00")).toBeTruthy();
    // Counted cash and Closed are unchanged.
    expect(card().getByText("GHS 250.00")).toBeTruthy();
    expect(card().getByText("10 Nov 2026, 16:01")).toBeTruthy();
    expect(card().getByText("Updated after close")).toBeTruthy();
    expect(screen.getByText("Totals updated")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recalculate" })).toBeTruthy();
    expect(salesReads()).toBeGreaterThan(before[0]!);
    expect(refundsReads()).toBeGreaterThan(before[1]!);
    expect(counts()).toBeGreaterThan(before[2]!);
    expect(screen.getByTestId(`sale-${uid(2001)}`)).toBeTruthy();
    const last = api.requests.filter((r) => r.path.startsWith("sales?")).pop()!;
    expect(last.path).toContain("limit=50&offset=0");
  });

  it("changed: a late sale appears after the reload", async () => {
    server.shifts = [shift(1)];
    await mount(url(1));
    expect(screen.getByText("No sales")).toBeTruthy();
    server.sales = [sale(1, uid(1))];
    server.recalc = [totals()];
    await press("Recalculate");
    expect(screen.getByTestId(`sale-${uid(2001)}`)).toBeTruthy();
  });

  it("unchanged: says so, keeps every value, and reloads nothing", async () => {
    server.shifts = [shift(1, { recalculated_at: at(11, 1) })];
    server.sales = [sale(1, uid(1))];
    server.recalc = [same];
    await mount(url(1));
    const before = [salesReads(), refundsReads(), counts()];
    await press("Recalculate");
    expect(screen.getByText("Totals are already up to date")).toBeTruthy();
    expect(screen.queryByText("Totals updated")).toBeNull();
    expect(card().getByText("No variance")).toBeTruthy();
    expect(card().getByText("Updated after close")).toBeTruthy();
    expect([salesReads(), refundsReads(), counts()]).toEqual(before);
  });

  it("unchanged: no Updated after close note appears when there was none", async () => {
    server.shifts = [shift(1)];
    server.recalc = [same];
    await mount(url(1));
    await press("Recalculate");
    expect(card().queryByText("Updated after close")).toBeNull();
  });

  it.each([
    ["from none to over", 0, 1500, "GHS 15.00 over"],
    ["from none to short", 0, -300, "GHS 3.00 short"],
    ["to zero", -1000, 0, "No variance"],
  ])(
    "changed variance %s: the text and the highlight follow",
    async (_n, from, to, text) => {
      server.shifts = [shift(1, { cash_variance: from })];
      server.recalc = [totals({ cash_variance: to })];
      await mount(url(1));
      expect(highlighted()).toBe(from !== 0);
      await press("Recalculate");
      expect(card().getByText(text)).toBeTruthy();
      expect(highlighted()).toBe(to !== 0);
    },
  );

  it("failure: shows the alert, Retry sends again and success restores Recalculate", async () => {
    server.shifts = [shift(1)];
    server.errors["rpc/recalculate_shift"] = new AdminApiError("server");
    await mount(url(1));
    await press("Recalculate");
    expect(screen.getByText("Could not recalculate this shift")).toBeTruthy();
    expect(screen.queryByText("Totals updated")).toBeNull();
    expect(card().getAllByText("GHS 250.00")).toHaveLength(2);
    expect(card().queryByText("Updated after close")).toBeNull();
    server.errors["rpc/recalculate_shift"] = undefined;
    server.recalc = [totals()];
    await press("Retry");
    expect(rpcRequests().map((r) => r.body)).toEqual([
      { shift_id: uid(1) },
      { shift_id: uid(1) },
    ]);
    expect(screen.queryByText("Could not recalculate this shift")).toBeNull();
    expect(screen.getByText("Totals updated")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recalculate" })).toBeTruthy();
  });

  it.each<[string, unknown]>([
    ["not JSON", "oops"],
    ["not an array", { changed: true }],
    ["no row", []],
    ["two rows", [totals(), totals()]],
    ["fractional money", [totals({ expected_cash: 100.5 })]],
    ["money as text", [totals({ card_total: "13000" })]],
    ["missing money", [{ ...totals(), mobile_money_total: undefined }]],
    ["changed not boolean", [totals({ changed: "true" })]],
  ])(
    "a 2xx answer that is %s is a failure and changes nothing",
    async (_n, body) => {
      server.shifts = [shift(1)];
      server.recalc = body;
      await mount(url(1));
      const before = [salesReads(), counts()];
      await press("Recalculate");
      expect(screen.getByText("Could not recalculate this shift")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.queryByText("Totals updated")).toBeNull();
      expect(screen.queryByText("Totals are already up to date")).toBeNull();
      expect(card().getAllByText("GHS 250.00")).toHaveLength(2);
      expect([salesReads(), counts()]).toEqual(before);
    },
  );

  it.each<[string, AdminApiError, boolean]>([
    ["offline", new AdminApiError("offline"), true],
    ["timeout", new AdminApiError("timeout"), true],
    ["server", new AdminApiError("server"), false],
    ["55000", new AdminApiError("server", "55000"), false],
    ["forbidden", new AdminApiError("forbidden"), false],
  ])(
    "a %s failure reports to the connection only when it is a connection error",
    async (_n, e, reported) => {
      server.shifts = [shift(1)];
      await mount(url(1));
      // The badge probe stays healthy, so only reportError can show the offline message.
      server.errors["rpc/recalculate_shift"] = e;
      await press("Recalculate");
      expect(!!screen.queryByText(OFFLINE_MESSAGE)).toBe(reported);
      // Offline replaces the screen with the message; any other failure keeps the alert.
      expect(!!screen.queryByText("Could not recalculate this shift")).toBe(
        !reported,
      );
    },
  );

  it("an open shift has no Recalculate button and sends no request", async () => {
    server.shifts = [shift(1, { closed_at: null, cash_variance: null })];
    await mount(url(1));
    expect(screen.queryByRole("button", { name: "Recalculate" })).toBeNull();
    expect(screen.queryByText("Recalculating...")).toBeNull();
    expect(screen.queryByText("Totals updated")).toBeNull();
    expect(rpcRequests()).toEqual([]);
  });

  it("the shifts list has no Recalculate button", async () => {
    server.shifts = [shift(1)];
    await mount();
    expect(screen.queryByText("Recalculate")).toBeNull();
  });

  it("while pending the button is disabled and a second press sends nothing", async () => {
    server.shifts = [shift(1)];
    server.recalc = [totals()];
    const g = gate();
    server.holds.push({ match: /^rpc\/recalculate_shift/, promise: g.promise });
    await mount(url(1));
    const b = screen.getByRole("button", { name: "Recalculate" });
    await act(async () => {
      fireEvent.press(b);
      fireEvent.press(b);
    });
    await settle();
    const busy = screen.getByRole("button", { name: "Recalculating..." });
    expect(busy.props.accessibilityState.disabled).toBe(true);
    await act(async () => {
      fireEvent.press(busy);
    });
    expect(rpcRequests()).toHaveLength(1);
    g.release();
    await settle();
    expect(screen.getByRole("button", { name: "Recalculate" })).toBeTruthy();
    expect(rpcRequests()).toHaveLength(1);
  });

  it("pressing again or coming back removes the old message", async () => {
    server.shifts = [shift(1)];
    server.recalc = [totals()];
    await mount("/admin/shifts");
    await openFromList(1);
    await press("Recalculate");
    expect(screen.getByText("Totals updated")).toBeTruthy();
    server.recalc = [same];
    await press("Recalculate");
    expect(screen.queryByText("Totals updated")).toBeNull();
    expect(screen.getByText("Totals are already up to date")).toBeTruthy();
    await press("Back");
    await openFromList(1);
    expect(screen.queryByText("Totals are already up to date")).toBeNull();
    expect(screen.queryByText("Totals updated")).toBeNull();
  });

  it("an answer arriving after the Admin moved to another shift is ignored", async () => {
    server.shifts = [shift(1), shift(2, { opened_at: at(11, 8) })];
    server.recalc = [totals()];
    const g = gate();
    server.holds.push({ match: /^rpc\/recalculate_shift/, promise: g.promise });
    await mount("/admin/shifts");
    await openFromList(1);
    await press("Recalculate");
    await press("Back");
    await openFromList(2);
    const before = [salesReads(), counts()];
    g.release();
    await settle();
    expect(screen.queryByText("Totals updated")).toBeNull();
    expect(screen.queryByText("Could not recalculate this shift")).toBeNull();
    expect(card().getAllByText("GHS 250.00")).toHaveLength(2);
    expect(card().queryByText("Updated after close")).toBeNull();
    expect(screen.getByRole("button", { name: "Recalculate" })).toBeTruthy();
    expect([salesReads(), counts()]).toEqual(before);
  });
});
