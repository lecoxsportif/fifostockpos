import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState, StyleSheet } from "react-native";
import { ACCOUNTS, makeEnv, seedStore } from "../../auth/testing/harness";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import { AdminApiError, type AdminResponse } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";
import {
  barPercents,
  checkRange,
  currentMonth,
  formatMargin,
  oversoldNotice,
  sortItems,
  type ItemRow,
  type ReportRow,
} from "./model";

// ---- fake server -----------------------------------------------------------

type Row = Record<string, unknown>;

/** The #18 worked example: revenue 1940, cogs 1250, profit 690, margin 35.6. */
const range = (o: Row = {}): Row => ({
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  gross_sales: 2000,
  refunds: 60,
  revenue: 1940,
  revenue_cash: 1200,
  revenue_card: 540,
  revenue_mobile_money: 200,
  cogs: 1250,
  gross_profit: 690,
  margin_percent: 35.6,
  oversold_units: 0,
  // The #60 worked example for the month: 200 + 120 - 100 + 120 = 340 shrinkage.
  shrinkage_damaged: 200,
  shrinkage_missing: 120,
  shrinkage_found: -100,
  shrinkage_other: 120,
  shrinkage: 340,
  profit_after_shrinkage: 350,
  ...o,
});
const NO_SHRINKAGE = {
  shrinkage_damaged: 0,
  shrinkage_missing: 0,
  shrinkage_found: 0,
  shrinkage_other: 0,
  shrinkage: 0,
};
const bucket = (date: string, revenue: number, profit: number, o: Row = {}) =>
  range({
    period_start: date,
    period_end: date,
    revenue,
    gross_profit: profit,
    ...NO_SHRINKAGE,
    profit_after_shrinkage: profit,
    ...o,
  });
const RICE: Row = {
  item_id: "00000000-0000-4000-8000-000000000001",
  item_name: "Rice",
  item_unit: "50kg bag",
  item_active: true,
  quantity_sold: 11,
  revenue: 1740,
  cogs: 1160,
  gross_profit: 580,
  margin_percent: 33.3,
  oversold_units: 0,
  shrinkage_damaged: 200,
  shrinkage_missing: 120,
  shrinkage_found: -100,
  shrinkage_other: 120,
  shrinkage: 340,
  profit_after_shrinkage: 240,
};
const SUGAR: Row = {
  item_id: "00000000-0000-4000-8000-000000000002",
  item_name: "Sugar",
  item_unit: "bag",
  item_active: false,
  quantity_sold: 1,
  revenue: 200,
  cogs: 90,
  gross_profit: 110,
  margin_percent: 55,
  oversold_units: 0,
  ...NO_SHRINKAGE,
  profit_after_shrinkage: 110,
};

interface Server {
  totals: Row;
  chart: Row[];
  items: Row[];
  /** Raw bodies or errors for the next requests, in order of arrival. */
  errors: unknown[];
  raw: unknown[];
  gates: Array<Promise<void>>;
}

const ok = (body: unknown): AdminResponse => ({
  status: 200,
  headers: { get: () => null },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

function serve(api: FakeAdminApi): Server {
  const server: Server = {
    totals: range(),
    chart: [bucket("2026-11-03", 1800, 560)],
    items: [RICE, SUGAR],
    errors: [],
    raw: [],
    gates: [],
  };
  api.request.mockImplementation(
    async (method: string, path: string, opts: { body?: unknown } = {}) => {
      api.requests.push({ method, path, headers: {}, body: opts.body });
      const gate = server.gates.shift();
      if (gate) await gate;
      const err = server.errors.shift();
      if (err) throw err;
      if (server.raw.length > 0) return ok(server.raw.shift());
      const body = opts.body as { period?: string };
      if (path === "rpc/admin_profit_report")
        return ok(body.period === "range" ? [server.totals] : server.chart);
      if (path === "rpc/admin_profit_report_items") return ok(server.items);
      throw new AdminApiError("server");
    },
  );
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

async function mount() {
  const env = makeEnv();
  seedStore(env.store, ACCOUNTS.admin);
  env.client.profileOverride = ACCOUNTS.admin.profile;
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", { initialUrl: "/admin/reports" });
  await settle();
  return view;
}

const press = async (name: string) => {
  await fireEvent.press(screen.getByRole("button", { name }));
  await settle();
};
const choose = async (name: string) => {
  await fireEvent.press(screen.getByRole("radio", { name }));
  await settle();
};
const typeInto = async (label: string, value: string) => {
  await fireEvent.changeText(screen.getByLabelText(label), value);
  await settle();
};
const pull = async () => {
  const { refreshControl } = screen.getByTestId("admin-scroll").props;
  await act(async () => {
    refreshControl.props.onRefresh();
  });
  await settle();
};
const bodies = () => api.requests.map((r) => [r.path, r.body]);
const totals = () => screen.getByTestId("report-totals");
const textsOf = (el: Parameters<typeof within>[0]) =>
  within(el)
    .queryAllByText(/./)
    .map((t) => String(t.props.children));
const anyText = (re: RegExp) => screen.queryAllByText(re).length;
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

// ---- model -------------------------------------------------------------------

describe("model", () => {
  it("currentMonth is the UTC month whatever the phone zone is", () => {
    expect(currentMonth(new Date("2026-11-30T23:30:00Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(currentMonth(new Date("2026-12-01T00:00:00Z"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(currentMonth(new Date("2028-02-10T00:00:00Z")).to).toBe(
      "2028-02-29",
    );
  });

  it("the phone zone America/New_York does not change the default month", () => {
    // Jest runs in UTC; make the local getters answer as New York would.
    const ny = (d: Date) => {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          year: "numeric",
          month: "numeric",
          day: "numeric",
        })
          .formatToParts(d)
          .map((p) => [p.type, Number(p.value)]),
      );
      return parts as { year: number; month: number; day: number };
    };
    jest.spyOn(Date.prototype, "getFullYear").mockImplementation(function (
      this: Date,
    ) {
      return ny(this).year;
    });
    jest.spyOn(Date.prototype, "getMonth").mockImplementation(function (
      this: Date,
    ) {
      return ny(this).month - 1;
    });
    jest.spyOn(Date.prototype, "getDate").mockImplementation(function (
      this: Date,
    ) {
      return ny(this).day;
    });
    // 19:00 on 30 November in New York is already 1 December in Ghana.
    expect(currentMonth(new Date("2026-12-01T00:00:00Z"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(currentMonth(new Date("2026-11-30T23:30:00Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  it("checkRange: valid, one day and exactly 1000 days", () => {
    expect(checkRange("2026-11-01", "2026-11-30").range).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(checkRange("2026-11-05", "2026-11-05").range).not.toBeNull();
    // 2026-01-01 + 999 days = 2028-09-26
    expect(checkRange("2026-01-01", "2028-09-26").range).not.toBeNull();
    expect(checkRange("2026-01-01", "2028-09-27")).toMatchObject({
      range: null,
      toError: "Choose at most 1000 days",
    });
  });

  it("checkRange: the error texts", () => {
    const F = "Enter the date as YYYY-MM-DD";
    expect(checkRange("", "2026-11-30")).toMatchObject({ fromError: F });
    expect(checkRange("2026-11-01", "")).toMatchObject({ toError: F });
    expect(checkRange("2026-02-30", "2026-11-30")).toMatchObject({
      fromError: F,
    });
    expect(checkRange("2026-11-30", "2026-11-01")).toMatchObject({
      range: null,
      toError: "The end date is before the start date",
    });
    const B = "Dates must be between 2000-01-01 and 2100-12-31";
    expect(checkRange("1999-12-31", "2000-01-02")).toMatchObject({
      range: null,
      fromError: B,
    });
    expect(checkRange("2100-12-30", "2101-01-01")).toMatchObject({
      range: null,
      toError: B,
    });
    expect(checkRange("2000-01-01", "2000-01-01").range).not.toBeNull();
    expect(checkRange("2100-12-31", "2100-12-31").range).not.toBeNull();
  });

  it("formatMargin", () => {
    expect(formatMargin(35.6)).toBe("35.6%");
    expect(formatMargin(55)).toBe("55.0%");
    expect(formatMargin(0)).toBe("0.0%");
    expect(formatMargin(-12.5)).toBe("-12.5%");
  });

  it("oversoldNotice for 3, 1, 0 and -2", () => {
    expect(oversoldNotice(3)).toBe(
      "Figures are incomplete: 3 units were sold with no recorded cost. Their cost is not in COGS or profit",
    );
    expect(oversoldNotice(1)).toBe(
      "Figures are incomplete: 1 unit was sold with no recorded cost. Their cost is not in COGS or profit",
    );
    expect(oversoldNotice(0)).toBeNull();
    expect(oversoldNotice(-2)).toBeNull();
  });

  it("barPercents: share of the largest absolute value, no NaN when all 0", () => {
    const r = (revenue: number, grossProfit: number) =>
      ({ revenue, grossProfit }) as ReportRow;
    expect(barPercents([r(1800, 560), r(0, -900)])).toEqual([
      [100, 31],
      [0, 50],
    ]);
    expect(barPercents([r(0, 0)])).toEqual([[0, 0]]);
    expect(barPercents([r(1, 100000)])).toEqual([[1, 100]]);
    expect(barPercents([])).toEqual([]);
  });

  it("sortItems: highest first, ties keep the server order, negatives last", () => {
    const i = (id: string, p: number, m: number) =>
      ({ id, grossProfit: p, marginPercent: m }) as ItemRow;
    const items = [i("a", 0, 0), i("b", 5, 10), i("c", 5, 20), i("d", -3, -1)];
    expect(sortItems(items, "default").map((x) => x.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(sortItems(items, "profit").map((x) => x.id)).toEqual([
      "b",
      "c",
      "a",
      "d",
    ]);
    expect(sortItems(items, "margin").map((x) => x.id)).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
  });
});

// ---- requests ------------------------------------------------------------------

describe("requests and dates", () => {
  it("opening sends exactly three POST rpc requests with the right bodies", async () => {
    await mount();
    expect(screen.getByRole("header", { name: "Reports" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(api.requests.map((r) => r.method)).toEqual(["POST", "POST", "POST"]);
    expect(bodies()).toEqual([
      [
        "rpc/admin_profit_report",
        { period: "range", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
      [
        "rpc/admin_profit_report",
        { period: "day", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
      [
        "rpc/admin_profit_report_items",
        { start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
    ]);
    expect(api.count).not.toHaveBeenCalledWith(
      expect.stringContaining("report"),
      expect.anything(),
    );
  });

  it("defaults to the Ghana month at the month edge (UTC clock)", async () => {
    jest.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    await mount();
    expect(screen.getByLabelText("From").props.value).toBe("2026-12-01");
    expect(screen.getByLabelText("To").props.value).toBe("2026-12-31");
  });

  it("Day is the default and marked by a tick; Week asks for the chart only", async () => {
    await mount();
    expect(
      screen.getByRole("radio", { name: "Day" }).props.accessibilityState,
    ).toEqual({ checked: true });
    expect(screen.getByText("✓ Day")).toBeTruthy();
    api.requests.length = 0;
    await choose("Week");
    expect(screen.getByText("✓ Week")).toBeTruthy();
    expect(bodies()).toEqual([
      [
        "rpc/admin_profit_report",
        { period: "week", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
    ]);
    api.requests.length = 0;
    await choose("Month");
    expect(
      api.requests.map((r) => (r.body as { period: string }).period),
    ).toEqual(["month"]);
  });

  it("sends typed dates unchanged and sends nothing for invalid input", async () => {
    await mount();
    api.requests.length = 0;
    await typeInto("From", "2026-10-05");
    expect(bodies().map((b) => b[0])).toEqual([
      "rpc/admin_profit_report",
      "rpc/admin_profit_report",
      "rpc/admin_profit_report_items",
    ]);
    expect(api.requests[0]?.body).toEqual({
      period: "range",
      start_date: "2026-10-05",
      end_date: "2026-11-30",
    });
    api.requests.length = 0;

    await typeInto("To", "2026-10-01");
    expect(
      screen.getByText("The end date is before the start date"),
    ).toBeTruthy();
    await typeInto("To", "");
    expect(screen.getByText("Enter the date as YYYY-MM-DD")).toBeTruthy();
    await typeInto("To", "2031-10-01");
    expect(screen.getByText("Choose at most 1000 days")).toBeTruthy();
    await typeInto("From", "1999-01-01");
    await typeInto("To", "1999-01-05");
    expect(
      screen.getAllByText("Dates must be between 2000-01-01 and 2100-12-31"),
    ).toHaveLength(2);
    expect(api.requests).toHaveLength(0);
    // The last valid result stays.
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();

    await typeInto("From", "2026-11-01");
    await typeInto("To", "2026-11-30");
    expect(screen.queryByText("Choose at most 1000 days")).toBeNull();
  });

  it("one day (From equal To) is valid", async () => {
    await mount();
    api.requests.length = 0;
    await typeInto("To", "2026-11-01");
    expect(api.requests[0]?.body).toEqual({
      period: "range",
      start_date: "2026-11-01",
      end_date: "2026-11-01",
    });
  });
});

// ---- totals and payment split --------------------------------------------------

describe("totals", () => {
  it("shows the #18 worked example from the range row", async () => {
    await mount();
    expect(textsOf(totals())).toEqual([
      "Totals",
      "Revenue",
      "GHS 19.40",
      "Refunds",
      "GHS 0.60",
      "COGS",
      "GHS 12.50",
      "Gross profit",
      "GHS 6.90",
      "Margin",
      "35.6%",
      "Shrinkage",
      "GHS 3.40",
      "Profit after shrinkage",
      "GHS 3.50",
      "Damaged",
      "GHS 2.00",
      "Missing",
      "GHS 1.20",
      "Found",
      "-GHS 1.00",
      "Other",
      "GHS 1.20",
      "Cash",
      "GHS 12.00",
      "Card",
      "GHS 5.40",
      "Mobile Money",
      "GHS 2.00",
    ]);
    expect(within(totals()).queryByText(/Gross sales/)).toBeNull();
    expect(anyText(/GHS 20\.00/)).toBe(0);
  });

  it("takes the totals from the range row, not from the chart or items", async () => {
    server.chart = [
      bucket("2026-11-03", 100, 10),
      bucket("2026-11-04", 200, 20),
    ];
    await mount();
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();
    expect(within(totals()).queryByText("GHS 3.00")).toBeNull();
  });

  it("shows negative amounts with a minus and zero margin as 0.0%", async () => {
    server.totals = range({
      revenue: -1400,
      cogs: -870,
      gross_profit: -5,
      margin_percent: 0,
      refunds: 1400,
    });
    await mount();
    expect(within(totals()).getByText("-GHS 14.00")).toBeTruthy();
    expect(within(totals()).getByText("-GHS 8.70")).toBeTruthy();
    expect(within(totals()).getByText("-GHS 0.05")).toBeTruthy();
    expect(within(totals()).getByText("0.0%")).toBeTruthy();
  });

  it("shows 55 as 55.0%", async () => {
    server.totals = range({ margin_percent: 55 });
    await mount();
    expect(within(totals()).getByText("55.0%")).toBeTruthy();
  });
});

describe("no cost arithmetic", () => {
  it("shows the server's figures even when they do not add up", async () => {
    server.totals = range({
      revenue: 1000,
      cogs: 600,
      gross_profit: 123,
      margin_percent: 77.7,
      revenue_cash: 1,
      revenue_card: 2,
      revenue_mobile_money: 3,
    });
    server.chart = [bucket("2026-11-03", 1000, 123, { margin_percent: 77.7 })];
    server.items = [
      {
        ...RICE,
        revenue: 1000,
        cogs: 600,
        gross_profit: 123,
        margin_percent: 77.7,
      },
    ];
    await mount();
    for (const t of [
      "GHS 10.00",
      "GHS 6.00",
      "GHS 1.23",
      "77.7%",
      "GHS 0.01",
      "GHS 0.02",
      "GHS 0.03",
    ])
      expect(within(totals()).getByText(t)).toBeTruthy();
    expect(anyText(/GHS 4\.00/)).toBe(0);
    expect(anyText(/40\.0%/)).toBe(0);
    const row = screen.getByTestId("chart-row");
    expect(textsOf(row)).toEqual([
      "2026-11-03",
      "Revenue",
      "GHS 10.00",
      "Gross profit",
      "GHS 1.23",
      "Shrinkage",
      "GHS 0.00",
      "Profit after shrinkage",
      "GHS 1.23",
    ]);
    const card = screen.getByTestId(`item-${RICE["item_id"]}`);
    expect(textsOf(card)).toContain("GHS 1.23");
    expect(textsOf(card)).toContain("77.7%");
    expect(textsOf(card)).not.toContain("GHS 4.00");
  });

  it("sorting never changes a displayed figure", async () => {
    await mount();
    const figures = () =>
      [RICE, SUGAR].map((i) =>
        textsOf(screen.getByTestId(`item-${i["item_id"]}`)).join("|"),
      );
    const before = figures();
    await choose("Sort by profit");
    expect(figures()).toEqual(before);
    await choose("Sort by margin");
    expect(figures()).toEqual(before);
  });

  it.each([
    ["null", null],
    ["a string", "100"],
    ["a fraction", 10.5],
  ])("a money value that is %s makes the report an error", async (_n, bad) => {
    server.raw = [JSON.stringify([range({ revenue: bad })])];
    await mount();
    expect(screen.getByText("Could not load the report")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(anyText(/GHS/)).toBe(0);
  });
});

// ---- chart -------------------------------------------------------------------

describe("chart", () => {
  it("shows a row per bucket in order, with labels, values and bars", async () => {
    server.chart = [
      bucket("2026-11-03", 1800, 560),
      bucket("2026-11-04", 0, 0),
      bucket("2026-11-05", -900, -450),
    ];
    await mount();
    const rows = screen.getAllByTestId("chart-row");
    expect(rows).toHaveLength(3);
    expect(textsOf(rows[0]!)).toEqual([
      "2026-11-03",
      "Revenue",
      "GHS 18.00",
      "Gross profit",
      "GHS 5.60",
      "Shrinkage",
      "GHS 0.00",
      "Profit after shrinkage",
      "GHS 5.60",
    ]);
    expect(rows[0]!.props.accessibilityLabel).toBe(
      "2026-11-03: revenue GHS 18.00, gross profit GHS 5.60",
    );
    expect(textsOf(rows[1]!)).toContain("GHS 0.00");
    expect(within(rows[1]!).queryAllByTestId("bar")).toHaveLength(0);
    expect(within(rows[2]!).getByText("-GHS 9.00")).toBeTruthy();
    expect(within(rows[2]!).getAllByTestId("bar")).toHaveLength(2);
    const widths = (r: (typeof rows)[number]) =>
      within(r)
        .queryAllByTestId("bar")
        .map((b) => StyleSheet.flatten(b.props.style).width);
    expect(widths(rows[0]!)).toEqual(["100%", "31%"]);
    expect(widths(rows[2]!)).toEqual(["50%", "25%"]);
    expect(screen.queryByText(/Weeks and months at the edge/)).toBeNull();
  });

  it("all-zero chart has no bars and no NaN", async () => {
    server.chart = [bucket("2026-11-03", 0, 0)];
    await mount();
    expect(screen.queryAllByTestId("bar")).toHaveLength(0);
  });

  it("labels Week as a span and Month as year-month, with the edge note", async () => {
    await mount();
    server.chart = [
      range({ period_start: "2026-11-02", period_end: "2026-11-08" }),
    ];
    await choose("Week");
    expect(
      within(screen.getByTestId("chart-row")).getByText(
        "2026-11-02 to 2026-11-08",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Weeks and months at the edge of the range count only the days you chose",
      ),
    ).toBeTruthy();
    server.chart = [
      range({ period_start: "2026-11-01", period_end: "2026-11-30" }),
    ];
    await choose("Month");
    expect(
      within(screen.getByTestId("chart-row")).getByText("2026-11"),
    ).toBeTruthy();
    expect(screen.getByText(/Weeks and months at the edge/)).toBeTruthy();
  });

  it("shows 30 rows for a month and 1000 rows for a 1000-day range", async () => {
    const days = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        bucket(
          new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
          0,
          0,
        ),
      );
    server.chart = days(30);
    await mount();
    expect(screen.getAllByTestId("chart-row")).toHaveLength(30);
    server.chart = days(1000);
    await typeInto("From", "2026-01-01");
    await typeInto("To", "2028-09-26");
    expect(screen.getAllByTestId("chart-row")).toHaveLength(1000);
    expect(screen.queryByText("Could not load the report")).toBeNull();
  });
});

// ---- items -------------------------------------------------------------------

describe("items", () => {
  it("shows a card per item and Inactive only for inactive items", async () => {
    await mount();
    const rice = screen.getByTestId(`item-${RICE["item_id"]}`);
    expect(textsOf(rice)).toEqual([
      "Rice",
      "50kg bag",
      "Sold",
      "11",
      "Revenue",
      "GHS 17.40",
      "Gross profit",
      "GHS 5.80",
      "Margin",
      "33.3%",
      "Shrinkage",
      "GHS 3.40",
      "Profit after shrinkage",
      "GHS 2.40",
    ]);
    const sugar = screen.getByTestId(`item-${SUGAR["item_id"]}`);
    expect(within(sugar).getByText("Inactive")).toBeTruthy();
    expect(within(sugar).getByText("55.0%")).toBeTruthy();
    expect(within(rice).queryByText("Inactive")).toBeNull();
  });

  it("shows a fractional quantity as sent and an all-zero item", async () => {
    server.items = [
      {
        ...RICE,
        quantity_sold: 2.5,
        revenue: 0,
        gross_profit: 0,
        margin_percent: 0,
      },
    ];
    await mount();
    const card = screen.getByTestId(`item-${RICE["item_id"]}`);
    expect(within(card).getByText("2.5")).toBeTruthy();
    expect(within(card).getAllByText("GHS 0.00")).toHaveLength(2);
  });

  it("keeps the server order by default and sorts by profit and margin", async () => {
    server.items = [SUGAR, RICE];
    await mount();
    const order = () =>
      screen
        .getAllByTestId(/^item-/)
        .map(
          (c) => within(c).getAllByText(/^(Rice|Sugar)$/)[0]!.props.children,
        );
    expect(order()).toEqual(["Sugar", "Rice"]);
    expect(screen.getByText("✓ Default order")).toBeTruthy();
    await choose("Sort by profit");
    expect(order()).toEqual(["Rice", "Sugar"]);
    expect(screen.getByText("✓ Sort by profit")).toBeTruthy();
    await choose("Sort by margin");
    expect(order()).toEqual(["Sugar", "Rice"]);
    await choose("Default order");
    expect(order()).toEqual(["Sugar", "Rice"]);
  });

  it("sorting sends no request", async () => {
    await mount();
    api.requests.length = 0;
    await choose("Sort by profit");
    expect(api.requests).toHaveLength(0);
  });

  it("an item with oversold units shows the cost incomplete line", async () => {
    server.items = [{ ...RICE, oversold_units: 4 }, SUGAR];
    await mount();
    expect(
      within(screen.getByTestId(`item-${RICE["item_id"]}`)).getByText(
        "Cost incomplete: 4 units sold with no recorded cost",
      ),
    ).toBeTruthy();
    expect(anyText(/Cost incomplete/)).toBe(1);
  });
});

// ---- notice, empty ----------------------------------------------------------

describe("oversold notice and empty period", () => {
  it.each([
    [
      3,
      "Figures are incomplete: 3 units were sold with no recorded cost. Their cost is not in COGS or profit",
    ],
    [
      1,
      "Figures are incomplete: 1 unit was sold with no recorded cost. Their cost is not in COGS or profit",
    ],
    [0, null],
    [-2, null],
  ])("range oversold_units %i", async (units, text) => {
    server.totals = range({ oversold_units: units });
    // A bucket with oversold units never makes the notice.
    server.chart = [bucket("2026-11-03", 1, 1, { oversold_units: 9 })];
    await mount();
    if (text) expect(screen.getByText(text)).toBeTruthy();
    else expect(anyText(/Figures are incomplete/)).toBe(0);
  });

  it("an empty period shows zero totals and the empty text, no chart or items", async () => {
    server.totals = range({
      refunds: 0,
      revenue: 0,
      revenue_cash: 0,
      revenue_card: 0,
      revenue_mobile_money: 0,
      cogs: 0,
      gross_profit: 0,
      margin_percent: 0,
    });
    server.chart = [bucket("2026-11-03", 0, 0)];
    server.items = [];
    await mount();
    expect(screen.getByText("no sales in this period")).toBeTruthy();
    expect(within(totals()).getAllByText("GHS 0.00")).toHaveLength(7);
    expect(within(totals()).getByText("0.0%")).toBeTruthy();
    expect(screen.queryByTestId("report-chart")).toBeNull();
    expect(screen.queryByTestId("report-items")).toBeNull();
    expect(screen.queryByText("Could not load the report")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a refund-only period is not empty and shows negative amounts", async () => {
    server.totals = range({ revenue: -500, gross_profit: -200, cogs: -300 });
    server.items = [{ ...RICE, revenue: -500, gross_profit: -200 }];
    await mount();
    expect(screen.queryByText("no sales in this period")).toBeNull();
    expect(within(totals()).getByText("-GHS 5.00")).toBeTruthy();
    expect(within(totals()).getByText("-GHS 2.00")).toBeTruthy();
    expect(screen.getByTestId("report-chart")).toBeTruthy();
  });
});

// ---- shrinkage (#60) -------------------------------------------------------------

describe("shrinkage", () => {
  it("shows Shrinkage, Profit after shrinkage and the four categories below Margin", async () => {
    await mount();
    expect(within(totals()).getByText("Shrinkage")).toBeTruthy();
    expect(within(totals()).getByText("GHS 3.40")).toBeTruthy();
    expect(within(totals()).getByText("GHS 3.50")).toBeTruthy();
    // Gross profit and Margin keep their #18 figures.
    expect(within(totals()).getByText("GHS 6.90")).toBeTruthy();
    expect(within(totals()).getByText("35.6%")).toBeTruthy();
    expect(within(totals()).getByText("-GHS 1.00")).toBeTruthy();
  });

  it("shows every new line as GHS 0.00 when there are no adjustments", async () => {
    server.totals = range({
      ...NO_SHRINKAGE,
      profit_after_shrinkage: 690,
    });
    await mount();
    for (const label of ["Shrinkage", "Damaged", "Missing", "Found", "Other"]) {
      const line = within(totals()).getByText(label).parent!;
      expect(within(line).getByText("GHS 0.00")).toBeTruthy();
    }
  });

  it("shows a negative shrinkage and a profit below zero with a minus", async () => {
    server.totals = range({
      shrinkage_found: -300,
      shrinkage_damaged: 0,
      shrinkage_missing: 0,
      shrinkage_other: 0,
      shrinkage: -300,
      profit_after_shrinkage: 990,
    });
    server.chart = [
      bucket("2026-11-16", 0, 0, {
        shrinkage_other: 120,
        shrinkage: 120,
        profit_after_shrinkage: -120,
      }),
    ];
    await mount();
    expect(
      within(within(totals()).getByText("Shrinkage").parent!).getByText(
        "-GHS 3.00",
      ),
    ).toBeTruthy();
    const row = screen.getByTestId("chart-row");
    expect(within(row).getByText("-GHS 1.20")).toBeTruthy();
    expect(within(row).getByText("GHS 1.20")).toBeTruthy();
  });

  it("shows Shrinkage and Profit after shrinkage on each period row and item card", async () => {
    server.chart = [
      bucket("2026-11-11", 0, 0, {
        shrinkage_damaged: 200,
        shrinkage_missing: 120,
        shrinkage: 320,
        profit_after_shrinkage: -320,
      }),
    ];
    await mount();
    const row = screen.getByTestId("chart-row");
    expect(within(row).getByText("GHS 3.20")).toBeTruthy();
    expect(within(row).getByText("-GHS 3.20")).toBeTruthy();
    const sugar = screen.getByTestId(`item-${SUGAR["item_id"]}`);
    expect(within(sugar).getByText("Shrinkage")).toBeTruthy();
    expect(within(sugar).getByText("Profit after shrinkage")).toBeTruthy();
    expect(within(sugar).getAllByText("GHS 1.10")).toHaveLength(2);
  });

  it("sorting keeps using gross profit and margin, not shrinkage", async () => {
    // Rice has the bigger gross profit (580) but the smaller profit after shrinkage (240 vs 400).
    server.items = [
      { ...SUGAR, gross_profit: 400, profit_after_shrinkage: 400 },
      RICE,
    ];
    await mount();
    await choose("Sort by profit");
    const ids = screen
      .getAllByTestId(/^item-/)
      .map((e) => e.props.testID as string);
    expect(ids).toEqual([
      `item-${RICE["item_id"]}`,
      `item-${SUGAR["item_id"]}`,
    ]);
  });

  it("a period with only adjustments is not empty", async () => {
    server.totals = range({
      refunds: 0,
      revenue: 0,
      revenue_cash: 0,
      revenue_card: 0,
      revenue_mobile_money: 0,
      cogs: 0,
      gross_profit: 0,
      margin_percent: 0,
      shrinkage_damaged: 0,
      shrinkage_missing: 0,
      shrinkage_found: 0,
      shrinkage_other: 120,
      shrinkage: 120,
      profit_after_shrinkage: -120,
    });
    server.chart = [
      bucket("2026-11-18", 0, 0, {
        shrinkage_other: 120,
        shrinkage: 120,
        profit_after_shrinkage: -120,
      }),
    ];
    server.items = [
      {
        ...RICE,
        quantity_sold: 0,
        revenue: 0,
        cogs: 0,
        gross_profit: 0,
        margin_percent: 0,
        shrinkage_damaged: 0,
        shrinkage_missing: 0,
        shrinkage_found: 0,
        shrinkage_other: 120,
        shrinkage: 120,
        profit_after_shrinkage: -120,
      },
    ];
    await mount();
    expect(screen.queryByText("no sales in this period")).toBeNull();
    expect(screen.getByTestId(`item-${RICE["item_id"]}`)).toBeTruthy();
    expect(screen.getByTestId("report-chart")).toBeTruthy();
  });

  it.each([
    ["totals", "shrinkage"],
    ["totals", "profit_after_shrinkage"],
    ["totals", "shrinkage_found"],
    ["chart", "shrinkage_damaged"],
    ["items", "shrinkage_missing"],
  ])("an answer lacking %s %s is an error", async (which, key) => {
    const drop = (r: Row) => {
      const rest = { ...r };
      delete rest[key];
      return rest;
    };
    if (which === "totals") server.totals = drop(range());
    else if (which === "chart")
      server.chart = [drop(bucket("2026-11-03", 1, 1))];
    else server.items = [drop(RICE)];
    await mount();
    expect(screen.getByText("Could not load the report")).toBeTruthy();
  });

  it.each([
    ["totals", 1.5],
    ["chart", "12"],
    ["items", 0.25],
  ])("a non-integer shrinkage in %s is an error", async (which, value) => {
    if (which === "totals") server.totals = range({ shrinkage: value });
    else if (which === "chart")
      server.chart = [bucket("2026-11-03", 1, 1, { shrinkage_other: value })];
    else server.items = [{ ...RICE, shrinkage_found: value }];
    await mount();
    expect(screen.getByText("Could not load the report")).toBeTruthy();
  });
});

// ---- loading, offline, errors ---------------------------------------------------

describe("loading, offline and errors", () => {
  it("shows Loading... while the answers are awaited and keeps the controls", async () => {
    const g = hold();
    server.gates = [g.p];
    await mount();
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(screen.getByLabelText("Loading")).toBeTruthy();
    expect(screen.getByLabelText("From")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Week" })).toBeTruthy();
    await g.release();
    expect(screen.queryByText("Loading...")).toBeNull();
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();
  });

  it("discards a late older answer", async () => {
    await mount();
    const old = hold();
    server.gates = [old.p, Promise.resolve(), Promise.resolve()];
    await typeInto("To", "2026-11-20"); // slow: three requests, the first waits
    server.totals = range({ revenue: 777 });
    await typeInto("To", "2026-11-25"); // newer
    await old.release();
    expect(within(totals()).getByText("GHS 7.77")).toBeTruthy();
    expect(within(totals()).queryByText("GHS 19.40")).toBeNull();
  });

  it("when one of the three fails nothing shows; Try again asks for all three", async () => {
    server.errors = [undefined, new AdminApiError("server")];
    // the second request fails
    await mount();
    expect(screen.getByText("Could not load the report")).toBeTruthy();
    expect(anyText(/GHS/)).toBe(0);
    api.requests.length = 0;
    await press("Try again");
    expect(api.requests).toHaveLength(3);
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();
  });

  it.each(["unauthorized", "forbidden", "server", "network"] as const)(
    "kind %s shows Could not load the report",
    async (kind) => {
      server.errors = [new AdminApiError(kind as never)];
      await mount();
      expect(screen.getByText("Could not load the report")).toBeTruthy();
    },
  );

  it("an answer that cannot be read is an error", async () => {
    server.raw = ["not json"];
    await mount();
    expect(screen.getByText("Could not load the report")).toBeTruthy();
  });

  it("a later failed load keeps the last report with a notice", async () => {
    await mount();
    server.errors = [new AdminApiError("server")];
    await typeInto("To", "2026-11-20");
    expect(
      screen.getByText("Could not refresh. Showing the last report"),
    ).toBeTruthy();
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();
    expect(screen.queryByText("Could not load the report")).toBeNull();
  });

  it("a failed period change keeps the last report with the notice", async () => {
    await mount();
    server.errors = [new AdminApiError("server")];
    await choose("Week");
    expect(
      screen.getByText("Could not refresh. Showing the last report"),
    ).toBeTruthy();
    expect(within(totals()).getByText("GHS 19.40")).toBeTruthy();
  });

  it("pull to refresh asks for all three again", async () => {
    await mount();
    api.requests.length = 0;
    await pull();
    expect(api.requests).toHaveLength(3);
  });

  it.each(["offline", "timeout"] as const)(
    "a %s failure is passed to reportError and the shell shows the offline message",
    async (kind) => {
      // The shell probe fails too; this test is about the request being reported.
      api.count.mockRejectedValue(new AdminApiError(kind));
      server.errors = [new AdminApiError(kind)];
      await mount();
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      expect(screen.queryByText("Loading...")).toBeNull();
    },
  );

  it("keeps the range across the offline view and asks again on return", async () => {
    await mount();
    await typeInto("From", "2026-11-05");
    api.requests.length = 0;
    api.count.mockRejectedValue(new AdminApiError("offline"));
    api.request.mockRejectedValue(new AdminApiError("offline"));
    await pull();
    await advance(60_000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeTruthy();
    const sentWhileOffline = api.request.mock.calls.length;
    await advance(60_000);
    expect(
      api.request.mock.calls.filter((c) => String(c[1]).includes("report"))
        .length,
    ).toBeLessThanOrEqual(sentWhileOffline);
    api.count.mockResolvedValue(0);
    server = serve(api);
    api.requests.length = 0;
    await press("Try again");
    await advance(60_000);
    expect(screen.getByLabelText("From").props.value).toBe("2026-11-05");
    expect(api.requests[0]?.body).toMatchObject({ start_date: "2026-11-05" });
  });

  it("sends no timer-driven requests", async () => {
    await mount();
    api.requests.length = 0;
    await advance(10 * 60_000);
    expect(api.requests).toHaveLength(0);
  });
});

// ---- accessibility ---------------------------------------------------------------

describe("accessibility", () => {
  it("buttons and radios are at least 48 dp high", async () => {
    await mount();
    for (const r of screen.getAllByRole("radio"))
      expect(
        StyleSheet.flatten(r.props.style).minHeight,
      ).toBeGreaterThanOrEqual(48);
    for (const b of screen.getAllByRole("button"))
      expect(
        StyleSheet.flatten(b.props.style).minHeight,
      ).toBeGreaterThanOrEqual(48);
  });

  it("the notice and the empty text are in polite live regions", async () => {
    server.totals = range({ oversold_units: 2 });
    await mount();
    const live = screen.getByText(/Figures are incomplete/).parent?.props
      .accessibilityLiveRegion;
    expect(live).toBe("polite");
  });
});
