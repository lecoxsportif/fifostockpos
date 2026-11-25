import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_TOKEN,
  installBackend,
  newId,
  reportRow,
  type Backend,
  type RawRow,
} from "../../lib/test/backend";
import { parseCsv } from "../../lib/test/csv-parse";
import { captureDownloads, type Downloads } from "../../lib/test/download";
import { resetStore } from "../../lib/test/next-mocks";
import { captureConsole, FAKE, settle } from "../../lib/test/ui";
import { ReportsView } from "./reports-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

let backend: Backend;
let downloads: Downloads;
const ZONE = process.env.TZ;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  downloads = captureDownloads();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-18T09:30:00Z"));
});

afterEach(() => {
  downloads.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.env.TZ = ZONE;
});

// ---- data of the #18 worked example and the mobile reports.test.tsx -----------

const bucket = (
  date: string,
  revenue: number,
  profit: number,
  o: RawRow = {},
) =>
  reportRow({
    period_start: date,
    period_end: date,
    revenue,
    gross_profit: profit,
    shrinkage_damaged: 0,
    shrinkage_missing: 0,
    shrinkage_found: 0,
    shrinkage_other: 0,
    shrinkage: 0,
    profit_after_shrinkage: profit,
    ...o,
  });
const RICE: RawRow = {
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
const SUGAR: RawRow = {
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
  shrinkage_damaged: 0,
  shrinkage_missing: 0,
  shrinkage_found: 0,
  shrinkage_other: 0,
  shrinkage: 0,
  profit_after_shrinkage: 110,
};

function serve(over: Partial<Backend["report"]> = {}) {
  backend.report = {
    totals: reportRow(),
    chart: [bucket("2026-11-03", 1800, 560)],
    items: [RICE, SUGAR],
    ...over,
  };
}

async function open() {
  const view = render(<ReportsView />);
  await settle();
  return view;
}

const click = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const choose = async (name: string) => {
  fireEvent.click(screen.getByRole("radio", { name }));
  await settle();
};
const typeInto = async (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await settle();
};
const bodies = () => backend.rpcCalls.map((c) => [c.name, c.body]);
const cellsOf = (row: HTMLElement) =>
  [...row.querySelectorAll("th, td")].map((c) => c.textContent);
const anyText = (re: RegExp | string) => screen.queryAllByText(re).length;
const lastFile = async () => {
  const f = downloads.files.at(-1);
  if (!f) throw new Error("no download");
  return { name: f.filename, text: await f.text() };
};

/** The Totals section as label to value. */
function totals(): Record<string, string> {
  const section = screen
    .getByRole("heading", { name: "Totals" })
    .closest("section") as HTMLElement;
  return Object.fromEntries(
    within(section)
      .getAllByRole("row")
      .map((r) => [
        within(r).getByRole("rowheader").textContent as string,
        within(r).getByRole("cell").textContent as string,
      ]),
  );
}

describe("requests and dates", () => {
  it("has the heading and sends exactly the three requests on opening", async () => {
    serve();
    await open();
    expect(
      screen.getByRole("heading", { level: 1, name: "Reports" }),
    ).toBeInTheDocument();
    expect(backend.apiCalls).toEqual([
      "GET /api/admin/reports?from=2026-11-01&to=2026-11-30&period=day",
    ]);
    expect(bodies()).toEqual([
      [
        "admin_profit_report",
        { period: "range", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
      [
        "admin_profit_report",
        { period: "day", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
      [
        "admin_profit_report_items",
        { start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
    ]);
  });

  it("defaults to the Ghana month at the month edge (UTC clock)", async () => {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    await open();
    expect(screen.getByLabelText("From")).toHaveValue("2026-12-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-12-31");
  });

  it("the default month ignores the browser zone (America/New_York)", async () => {
    process.env.TZ = "America/New_York";
    vi.setSystemTime(new Date("2026-11-30T23:30:00Z"));
    const first = await open();
    expect(screen.getByLabelText("From")).toHaveValue("2026-11-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-11-30");
    first.unmount();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    await open();
    expect(screen.getByLabelText("From")).toHaveValue("2026-12-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-12-31");
  });

  it("sends the typed dates unchanged whatever the browser zone", async () => {
    process.env.TZ = "America/New_York";
    await open();
    expect(backend.rpcCalls[0]?.body).toEqual({
      period: "range",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
    });
    backend.rpcCalls.length = 0;
    await typeInto("From", "2026-11-05");
    expect(backend.rpcCalls[0]?.body).toEqual({
      period: "range",
      start_date: "2026-11-05",
      end_date: "2026-11-30",
    });
  });

  it("the date fields are labelled date inputs with the bounds", async () => {
    await open();
    for (const label of ["From", "To"]) {
      const field = screen.getByLabelText(label);
      expect(field).toHaveAttribute("type", "date");
      expect(field).toHaveAttribute("min", "2000-01-01");
      expect(field).toHaveAttribute("max", "2100-12-31");
    }
  });

  it("applying a new range sends the three requests again", async () => {
    serve();
    await open();
    backend.rpcCalls.length = 0;
    await typeInto("To", "2026-11-15");
    expect(bodies()).toEqual([
      [
        "admin_profit_report",
        { period: "range", start_date: "2026-11-01", end_date: "2026-11-15" },
      ],
      [
        "admin_profit_report",
        { period: "day", start_date: "2026-11-01", end_date: "2026-11-15" },
      ],
      [
        "admin_profit_report_items",
        { start_date: "2026-11-01", end_date: "2026-11-15" },
      ],
    ]);
  });

  it.each([
    ["an empty date", "From", "", "Enter the date as YYYY-MM-DD"],
    [
      "an end before the start",
      "To",
      "2026-10-31",
      "The end date is before the start date",
    ],
    [
      "a date before 2000",
      "From",
      "1999-12-31",
      "Dates must be between 2000-01-01 and 2100-12-31",
    ],
    [
      "a date after 2100",
      "To",
      "2101-01-01",
      "Dates must be between 2000-01-01 and 2100-12-31",
    ],
    ["more than 1000 days", "To", "2029-11-01", "Choose at most 1000 days"],
  ])(
    "%s is blocked, shows a message and keeps the last result",
    async (_n, field, value, message) => {
      serve();
      await open();
      backend.rpcCalls.length = 0;
      await typeInto(field, value);
      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(backend.rpcCalls).toEqual([]);
      expect(totals().Revenue).toBe("GHS 19.40");
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    },
  );

  it("From equal to To and exactly 1000 days are valid", async () => {
    await open();
    backend.rpcCalls.length = 0;
    await typeInto("From", "2026-11-30");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(backend.rpcCalls).toHaveLength(3);
    backend.rpcCalls.length = 0;
    await typeInto("From", "2026-01-01");
    await typeInto("To", "2028-09-26");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(backend.rpcCalls.at(-1)?.body).toEqual({
      start_date: "2026-01-01",
      end_date: "2028-09-26",
    });
  });
});

describe("totals", () => {
  it("shows the #18 worked example", async () => {
    serve();
    await open();
    expect(totals()).toEqual({
      Revenue: "GHS 19.40",
      Refunds: "GHS 0.60",
      COGS: "GHS 12.50",
      "Gross profit": "GHS 6.90",
      Margin: "35.6%",
      Shrinkage: "GHS 3.40",
      "Profit after shrinkage": "GHS 3.50",
      Damaged: "GHS 2.00",
      Missing: "GHS 1.20",
      Found: "-GHS 1.00",
      Other: "GHS 1.20",
      Cash: "GHS 12.00",
      Card: "GHS 5.40",
      "Mobile Money": "GHS 2.00",
    });
    expect(screen.queryByText(/gross sales/i)).not.toBeInTheDocument();
  });

  it("shows the server's figures even when they do not add up", async () => {
    serve({
      totals: reportRow({
        revenue: 1000,
        cogs: 600,
        gross_profit: 123,
        margin_percent: 77.7,
        revenue_cash: 1,
        revenue_card: 2,
        revenue_mobile_money: 3,
        refunds: 0,
      }),
    });
    const { container } = await open();
    expect(totals()).toMatchObject({
      Revenue: "GHS 10.00",
      COGS: "GHS 6.00",
      "Gross profit": "GHS 1.23",
      Margin: "77.7%",
      Cash: "GHS 0.01",
      Card: "GHS 0.02",
      "Mobile Money": "GHS 0.03",
    });
    expect(container.textContent).not.toContain("GHS 4.00");
    expect(container.textContent).not.toContain("40.0%");
  });

  it("negative amounts have a leading minus and margin has one decimal", async () => {
    serve({
      totals: reportRow({
        revenue: -1400,
        refunds: -5,
        margin_percent: 55,
        gross_profit: 0,
      }),
    });
    await open();
    expect(totals()).toMatchObject({
      Revenue: "-GHS 14.00",
      Refunds: "-GHS 0.05",
      Margin: "55.0%",
      "Gross profit": "GHS 0.00",
    });
  });

  it.each([
    ["null", null],
    ["a string", "1940"],
    ["a fraction", 19.5],
  ])("a money value that is %s makes the report an error", async (_n, v) => {
    serve({ totals: reportRow({ revenue: v }) });
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the report",
    );
    expect(
      screen.queryByRole("heading", { name: "Totals" }),
    ).not.toBeInTheDocument();
  });

  it("an empty period shows zeros and no tables", async () => {
    serve({
      totals: reportRow({
        revenue: 0,
        refunds: 0,
        cogs: 0,
        gross_profit: 0,
        margin_percent: 0,
        revenue_cash: 0,
        revenue_card: 0,
        revenue_mobile_money: 0,
        shrinkage_damaged: 0,
        shrinkage_missing: 0,
        shrinkage_found: 0,
        shrinkage_other: 0,
        shrinkage: 0,
        profit_after_shrinkage: 0,
      }),
      chart: [],
      items: [],
    });
    await open();
    expect(totals()).toMatchObject({ Revenue: "GHS 0.00", Margin: "0.0%" });
    expect(screen.getByText("no sales in this period")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Over time" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Items" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Download periods CSV" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Download items CSV" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Download totals CSV" }),
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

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
  ])("the notice for %d oversold units", async (units, text) => {
    serve({ totals: reportRow({ oversold_units: units }) });
    const { container } = await open();
    if (text === null) expect(anyText(/Figures are incomplete/)).toBe(0);
    else {
      const notice = screen.getByText(text);
      expect(notice).toBeInTheDocument();
      // The notice is part of the print layout
      expect(notice.closest(".no-print")).toBeNull();
      expect(container.querySelector(".print-only")).not.toContainElement(
        notice,
      );
    }
  });

  it("uses the range row for the notice, not a bucket", async () => {
    serve({ chart: [bucket("2026-11-03", 1800, 560, { oversold_units: 5 })] });
    await open();
    expect(anyText(/Figures are incomplete/)).toBe(0);
  });
});

describe("the chart", () => {
  it("has Day selected by default, marked by a native radio state, and Week asks for the chart only", async () => {
    serve();
    await open();
    expect(screen.getByRole("radio", { name: "Day" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Week" })).not.toBeChecked();
    backend.rpcCalls.length = 0;
    backend.apiCalls.length = 0;
    await choose("Week");
    expect(screen.getByRole("radio", { name: "Week" })).toBeChecked();
    expect(bodies()).toEqual([
      [
        "admin_profit_report",
        { period: "week", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
    ]);
    expect(backend.apiCalls).toEqual([
      "GET /api/admin/reports?from=2026-11-01&to=2026-11-30&period=week&part=chart",
    ]);
    backend.rpcCalls.length = 0;
    await choose("Month");
    expect(bodies()).toEqual([
      [
        "admin_profit_report",
        { period: "month", start_date: "2026-11-01", end_date: "2026-11-30" },
      ],
    ]);
    // Totals and items did not change
    expect(totals().Revenue).toBe("GHS 19.40");
    expect(screen.getByText("Rice")).toBeInTheDocument();
  });

  it("has one row per bucket with the label, two values and the bars hidden from readers", async () => {
    serve({
      chart: [bucket("2026-11-03", 1800, 560), bucket("2026-11-04", 0, 0)],
    });
    await open();
    const region = screen.getByRole("region", {
      name: "Revenue and gross profit over time",
    });
    const rows = within(region).getAllByRole("row");
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual([
      "Period",
      "Revenue",
      "Gross profit",
      "Shrinkage",
      "Profit after shrinkage",
    ]);
    expect(cellsOf(rows[1] as HTMLElement)).toEqual([
      "2026-11-03",
      "GHS 18.00",
      "GHS 5.60",
      "GHS 0.00",
      "GHS 5.60",
    ]);
    // A zero bucket shows GHS 0.00 and no bar
    expect(cellsOf(rows[2] as HTMLElement)).toEqual([
      "2026-11-04",
      "GHS 0.00",
      "GHS 0.00",
      "GHS 0.00",
      "GHS 0.00",
    ]);
    expect(rows[2]?.querySelectorAll("rect")).toHaveLength(0);
    for (const svg of region.querySelectorAll("svg"))
      expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(anyText(/Weeks and months at the edge/)).toBe(0);
  });

  it("labels weeks and months and shows the edge note", async () => {
    serve({
      chart: [bucket("2026-11-02", 100, 50, { period_end: "2026-11-08" })],
    });
    await open();
    await choose("Week");
    expect(screen.getByText("2026-11-02 to 2026-11-08")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Weeks and months at the edge of the range count only the days you chose",
      ),
    ).toBeInTheDocument();
    await choose("Month");
    expect(screen.getByText("2026-11")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Weeks and months at the edge of the range count only the days you chose",
      ),
    ).toBeInTheDocument();
  });

  it("bars are an integer percent of the largest absolute value; negatives have a bar and a minus", async () => {
    serve({
      chart: [bucket("2026-11-03", 1800, 560), bucket("2026-11-04", 0, -900)],
    });
    const { container } = await open();
    const widths = [...container.querySelectorAll("tbody svg")].map((svg) =>
      [...svg.querySelectorAll("rect")].map((r) => r.getAttribute("width")),
    );
    expect(widths).toEqual([["100%"], ["31%"], [], ["50%"]]);
    const negative = container.querySelector(".bar-negative");
    expect(negative).not.toBeNull();
    // Gross profit and profit after shrinkage both show it
    expect(screen.getAllByText("-GHS 9.00")).toHaveLength(2);
  });

  it("all zero values give no bar and no NaN", async () => {
    serve({ chart: [bucket("2026-11-03", 0, 0)] });
    const { container } = await open();
    expect(container.querySelectorAll("tbody svg rect")).toHaveLength(0);
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("shows 30 rows for a 30-day Day range and 1000 rows for 1000 days", async () => {
    const days = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        bucket(
          new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10),
          100,
          10,
        ),
      );
    serve({ chart: days(30) });
    await open();
    const region = () =>
      screen.getByRole("region", {
        name: "Revenue and gross profit over time",
      });
    expect(region().querySelectorAll("tr")).toHaveLength(31);
    serve({ chart: days(1000) });
    await typeInto("From", "2026-01-01");
    await typeInto("To", "2028-09-26");
    expect(region().querySelectorAll("tr")).toHaveLength(1001);
    expect(screen.queryByText("Could not load the report")).toBeNull();
  }, 30_000);
});

describe("the item table", () => {
  const itemRows = () => {
    const region = screen.getByRole("region", { name: "Items sold" });
    return within(region).getAllByRole("row").slice(1);
  };
  const order = () => itemRows().map((r) => cellsOf(r)[0]);

  it("shows Item, Unit, Sold, Revenue, Gross profit and Margin per item", async () => {
    serve();
    await open();
    const region = screen.getByRole("region", { name: "Items sold" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual([
      "Item",
      "Unit",
      "Sold",
      "Revenue",
      "Gross profit",
      "Margin",
      "Shrinkage",
      "Profit after shrinkage",
    ]);
    expect(cellsOf(itemRows()[0] as HTMLElement)).toEqual([
      "Rice",
      "50kg bag",
      "11",
      "GHS 17.40",
      "GHS 5.80",
      "33.3%",
      "GHS 3.40",
      "GHS 2.40",
    ]);
    // An inactive item says so in words
    expect(
      within(itemRows()[1] as HTMLElement).getByText("Inactive"),
    ).toBeInTheDocument();
    expect(
      within(itemRows()[0] as HTMLElement).queryByText("Inactive"),
    ).toBeNull();
  });

  it("shows Sold as the server sent it and lists an item with all zero figures", async () => {
    serve({
      items: [
        { ...RICE, quantity_sold: 2.5 },
        {
          ...SUGAR,
          item_active: true,
          quantity_sold: 0,
          revenue: 0,
          cogs: 0,
          gross_profit: 0,
          margin_percent: 0,
          profit_after_shrinkage: 0,
        },
      ],
    });
    await open();
    expect(cellsOf(itemRows()[0] as HTMLElement)[2]).toBe("2.5");
    expect(cellsOf(itemRows()[1] as HTMLElement)).toEqual([
      "Sugar",
      "bag",
      "0",
      "GHS 0.00",
      "GHS 0.00",
      "0.0%",
      "GHS 0.00",
      "GHS 0.00",
    ]);
  });

  it("sorts by profit or margin, highest first, without changing a figure", async () => {
    serve();
    await open();
    expect(screen.getByRole("radio", { name: "Default order" })).toBeChecked();
    expect(order()).toEqual(["Rice", "SugarInactive"]);
    await choose("Sort by profit");
    expect(order()).toEqual(["Rice", "SugarInactive"]);
    await choose("Sort by margin");
    expect(order()).toEqual(["SugarInactive", "Rice"]);
    expect(cellsOf(itemRows()[0] as HTMLElement)[3]).toBe("GHS 2.00");
    await choose("Default order");
    expect(order()).toEqual(["Rice", "SugarInactive"]);
  });

  it("sorting does not send a request", async () => {
    serve();
    await open();
    backend.rpcCalls.length = 0;
    await choose("Sort by margin");
    expect(backend.rpcCalls).toEqual([]);
  });

  it("a negative profit sorts below 0 and ties keep the server order", async () => {
    const item = (id: string, name: string, p: number) => ({
      ...RICE,
      item_id: id,
      item_name: name,
      gross_profit: p,
      item_active: true,
    });
    serve({
      items: [
        item(newId(), "A", -3),
        item(newId(), "B", 5),
        item(newId(), "C", 5),
        item(newId(), "D", 0),
      ],
    });
    await open();
    await choose("Sort by profit");
    expect(order()).toEqual(["B", "C", "D", "A"]);
  });

  it.each([
    [1, "Cost incomplete: 1 unit sold with no recorded cost"],
    [4, "Cost incomplete: 4 units sold with no recorded cost"],
  ])("an item with %d oversold units says so in its row", async (n, text) => {
    serve({ items: [{ ...RICE, oversold_units: n }] });
    await open();
    expect(
      within(itemRows()[0] as HTMLElement).getByText(text),
    ).toBeInTheDocument();
  });

  it("an item without oversold units has no such line", async () => {
    serve();
    await open();
    expect(anyText(/Cost incomplete/)).toBe(0);
  });
});

describe("loading and failing", () => {
  it("shows Loading... in place of the results while loading, with the controls usable", async () => {
    render(<ReportsView />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading...");
    expect(screen.queryByRole("heading", { name: "Totals" })).toBeNull();
    expect(screen.getByLabelText("From")).toBeEnabled();
    await settle();
    expect(screen.queryByText("Loading...")).toBeNull();
  });

  it("only the answer to the newest range counts", async () => {
    serve();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    const old = {
      totals: reportRow({ revenue: 111 }),
      chart: [bucket("2026-11-03", 111, 11)],
      items: [] as RawRow[],
    };
    backend.override = (call) => {
      if (!call.url.includes("/rpc/") || held >= 3) return undefined;
      held++;
      const body = call.body as { period?: string };
      const answer = call.url.endsWith("admin_profit_report_items")
        ? old.items
        : body.period === "range"
          ? [old.totals]
          : old.chart;
      return gate.then(() => ({ status: 200, body: answer }));
    };
    render(<ReportsView />);
    await settle();
    await typeInto("To", "2026-11-15");
    expect(totals().Revenue).toBe("GHS 19.40");
    release();
    await settle();
    expect(totals().Revenue).toBe("GHS 19.40");
    expect(anyText("GHS 1.11")).toBe(0);
  });

  it("a failed first load says so and Try again asks for all three again", async () => {
    backend.override = () => ({ status: 500, body: { code: "XX000" } });
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the report",
    );
    expect(screen.queryByRole("heading", { name: "Totals" })).toBeNull();
    backend.override = null;
    serve();
    backend.rpcCalls.length = 0;
    await click("Try again");
    expect(backend.rpcCalls).toHaveLength(3);
    expect(totals().Revenue).toBe("GHS 19.40");
  });

  it.each([
    ["no answer", () => "network" as const],
    ["a server error", () => ({ status: 500, body: { code: "XX000" } })],
    [
      "a body that cannot be read",
      () => ({ status: 200, body: "not an array" }),
    ],
  ])(
    "%s from the database is Could not load the report",
    async (_n, answer) => {
      backend.override = (call) =>
        call.url.includes("/rpc/") ? answer() : undefined;
      await open();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not load the report",
      );
      expect(screen.queryByRole("heading", { name: "Totals" })).toBeNull();
    },
  );

  it("after a success a failed load keeps the last results and says so; Refresh asks for all three", async () => {
    serve();
    await open();
    backend.override = () => "network";
    await click("Refresh");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh. Showing the last report",
    );
    expect(totals().Revenue).toBe("GHS 19.40");
    backend.override = null;
    backend.rpcCalls.length = 0;
    await click("Refresh");
    expect(backend.rpcCalls).toHaveLength(3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed period change keeps labelling the old rows with the old period", async () => {
    serve({ chart: [bucket("2026-11-03", 1800, 560)] });
    await open();
    backend.override = () => "network";
    await choose("Week");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh");
    // Old rows are day rows: never shown as week labels
    expect(screen.getByText("2026-11-03")).toBeInTheDocument();
  });

  it("a session that ended shows the message with a link and keeps the last results", async () => {
    serve();
    await open();
    backend.fake.revoked.add(ADMIN_TOKEN);
    await click("Refresh");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(totals().Revenue).toBe("GHS 19.40");
  });

  it("a 403 never shows data", async () => {
    serve();
    await open();
    backend.fake.role = "cashier";
    await click("Refresh");
    expect(screen.queryByRole("heading", { name: "Totals" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the report",
    );
  });

  it("does not poll", async () => {
    serve();
    await open();
    const n = backend.rpcCalls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(backend.rpcCalls).toHaveLength(n);
  });

  it("logs and renders no token through a whole flow", async () => {
    serve();
    let html = "";
    const logged = await captureConsole(async () => {
      const { container } = await open();
      await choose("Week");
      await typeInto("To", "2026-11-15");
      await click("Download totals CSV");
      backend.override = () => ({ status: 500, body: { code: "XX000" } });
      await click("Refresh");
      html = container.innerHTML;
    });
    expect(logged).not.toContain(ADMIN_TOKEN);
    expect(html).not.toContain(ADMIN_TOKEN);
  });
});

const SHRINKAGE_HEADER = [
  "shrinkage_damaged_pesewas",
  "shrinkage_damaged_ghs",
  "shrinkage_missing_pesewas",
  "shrinkage_missing_ghs",
  "shrinkage_found_pesewas",
  "shrinkage_found_ghs",
  "shrinkage_other_pesewas",
  "shrinkage_other_ghs",
  "shrinkage_pesewas",
  "shrinkage_ghs",
  "profit_after_shrinkage_pesewas",
  "profit_after_shrinkage_ghs",
];

describe("CSV", () => {
  it("downloads the totals as one row with the typed dates", async () => {
    serve({ totals: reportRow({ oversold_units: 2 }) });
    await open();
    const before = backend.fake.calls.length;
    await click("Download totals CSV");
    const file = await lastFile();
    expect(file.name).toBe("report-totals-2026-11-01_to_2026-11-30.csv");
    expect(parseCsv(file.text)).toEqual([
      [
        "period_start",
        "period_end",
        "revenue_pesewas",
        "revenue_ghs",
        "refunds_pesewas",
        "refunds_ghs",
        "cogs_pesewas",
        "cogs_ghs",
        "gross_profit_pesewas",
        "gross_profit_ghs",
        "margin_percent",
        "cash_pesewas",
        "cash_ghs",
        "card_pesewas",
        "card_ghs",
        "mobile_money_pesewas",
        "mobile_money_ghs",
        "oversold_units",
        "shrinkage_damaged_pesewas",
        "shrinkage_damaged_ghs",
        "shrinkage_missing_pesewas",
        "shrinkage_missing_ghs",
        "shrinkage_found_pesewas",
        "shrinkage_found_ghs",
        "shrinkage_other_pesewas",
        "shrinkage_other_ghs",
        "shrinkage_pesewas",
        "shrinkage_ghs",
        "profit_after_shrinkage_pesewas",
        "profit_after_shrinkage_ghs",
      ],
      [
        "2026-11-01",
        "2026-11-30",
        "1940",
        "19.40",
        "60",
        "0.60",
        "1250",
        "12.50",
        "690",
        "6.90",
        "35.6",
        "1200",
        "12.00",
        "540",
        "5.40",
        "200",
        "2.00",
        "2",
        "200",
        "2.00",
        "120",
        "1.20",
        "-100",
        "-1.00",
        "120",
        "1.20",
        "340",
        "3.40",
        "350",
        "3.50",
      ],
    ]);
    expect(backend.fake.calls.length).toBe(before);
    expect(downloads.revoked).toHaveLength(1);
  });

  it("writes each money amount twice: the integer and the text", async () => {
    serve({
      totals: reportRow({
        revenue: 1940,
        refunds: 0,
        cogs: 1250,
        gross_profit: -1400,
        revenue_cash: -5,
        revenue_card: 0,
        revenue_mobile_money: 0,
      }),
    });
    await open();
    await click("Download totals CSV");
    const [header, row] = parseCsv((await lastFile()).text) as [
      string[],
      string[],
    ];
    const cell = (name: string) => row[header.indexOf(name)];
    expect([cell("revenue_pesewas"), cell("revenue_ghs")]).toEqual([
      "1940",
      "19.40",
    ]);
    expect([cell("refunds_pesewas"), cell("refunds_ghs")]).toEqual([
      "0",
      "0.00",
    ]);
    expect([cell("cogs_pesewas"), cell("cogs_ghs")]).toEqual(["1250", "12.50"]);
    expect([cell("gross_profit_pesewas"), cell("gross_profit_ghs")]).toEqual([
      "-1400",
      "-14.00",
    ]);
    expect([cell("cash_pesewas"), cell("cash_ghs")]).toEqual(["-5", "-0.05"]);
  });

  it("an empty period still has its totals row of zeros", async () => {
    serve({
      totals: reportRow({
        revenue: 0,
        refunds: 0,
        cogs: 0,
        gross_profit: 0,
        margin_percent: 0,
        revenue_cash: 0,
        revenue_card: 0,
        revenue_mobile_money: 0,
        shrinkage_damaged: 0,
        shrinkage_missing: 0,
        shrinkage_found: 0,
        shrinkage_other: 0,
        shrinkage: 0,
        profit_after_shrinkage: 0,
      }),
      chart: [],
      items: [],
    });
    await open();
    await click("Download totals CSV");
    const rows = parseCsv((await lastFile()).text);
    expect(rows).toHaveLength(2);
    expect(rows[1]?.slice(2)).toEqual([
      "0",
      "0.00",
      "0",
      "0.00",
      "0",
      "0.00",
      "0",
      "0.00",
      "0",
      "0",
      "0.00",
      "0",
      "0.00",
      "0",
      "0.00",
      "0",
      ...Array.from({ length: 6 }).flatMap(() => ["0", "0.00"]),
    ]);
  });

  it("downloads the period table, and only the header for no rows", async () => {
    serve({
      chart: [
        bucket("2026-11-03", 1800, 560),
        bucket("2026-11-04", 0, -1400, { margin_percent: 0 }),
      ],
    });
    await open();
    await click("Download periods CSV");
    const file = await lastFile();
    expect(file.name).toBe("report-periods-2026-11-01_to_2026-11-30.csv");
    expect(parseCsv(file.text)).toEqual([
      [
        "period_start",
        "period_end",
        "revenue_pesewas",
        "revenue_ghs",
        "gross_profit_pesewas",
        "gross_profit_ghs",
        "margin_percent",
        "oversold_units",
        "shrinkage_damaged_pesewas",
        "shrinkage_damaged_ghs",
        "shrinkage_missing_pesewas",
        "shrinkage_missing_ghs",
        "shrinkage_found_pesewas",
        "shrinkage_found_ghs",
        "shrinkage_other_pesewas",
        "shrinkage_other_ghs",
        "shrinkage_pesewas",
        "shrinkage_ghs",
        "profit_after_shrinkage_pesewas",
        "profit_after_shrinkage_ghs",
      ],
      [
        "2026-11-03",
        "2026-11-03",
        "1800",
        "18.00",
        "560",
        "5.60",
        "35.6",
        "0",
        ...Array.from({ length: 5 }).flatMap(() => ["0", "0.00"]),
        "560",
        "5.60",
      ],
      [
        "2026-11-04",
        "2026-11-04",
        "0",
        "0.00",
        "-1400",
        "-14.00",
        "0",
        "0",
        ...Array.from({ length: 5 }).flatMap(() => ["0", "0.00"]),
        "-1400",
        "-14.00",
      ],
    ]);
    serve({ chart: [] });
    await click("Refresh");
    await click("Download periods CSV");
    expect((await lastFile()).text).toBe(
      "period_start,period_end,revenue_pesewas,revenue_ghs,gross_profit_pesewas,gross_profit_ghs,margin_percent,oversold_units,shrinkage_damaged_pesewas,shrinkage_damaged_ghs,shrinkage_missing_pesewas,shrinkage_missing_ghs,shrinkage_found_pesewas,shrinkage_found_ghs,shrinkage_other_pesewas,shrinkage_other_ghs,shrinkage_pesewas,shrinkage_ghs,profit_after_shrinkage_pesewas,profit_after_shrinkage_ghs\r\n",
    );
  });

  it("downloads the items in the order chosen on screen, with the guard and UTF-8", async () => {
    serve({
      items: [
        RICE,
        { ...SUGAR, item_name: "=SUM(A1)" },
        {
          ...RICE,
          item_id: newId(),
          item_name: 'Tomaté, "red"',
          gross_profit: -5,
          margin_percent: -1,
          cogs: 105,
          revenue: 100,
        },
      ],
    });
    await open();
    await choose("Sort by profit");
    await click("Download items CSV");
    const file = await lastFile();
    expect(file.name).toBe("report-items-2026-11-01_to_2026-11-30.csv");
    const rows = parseCsv(file.text);
    expect(rows[0]).toEqual([
      "name",
      "unit",
      "active",
      "quantity_sold",
      "revenue_pesewas",
      "revenue_ghs",
      "cogs_pesewas",
      "cogs_ghs",
      "gross_profit_pesewas",
      "gross_profit_ghs",
      "margin_percent",
      "oversold_units",
      ...SHRINKAGE_HEADER,
    ]);
    expect(rows.slice(1)).toEqual([
      [
        "Rice",
        "50kg bag",
        "true",
        "11",
        "1740",
        "17.40",
        "1160",
        "11.60",
        "580",
        "5.80",
        "33.3",
        "0",
        "200",
        "2.00",
        "120",
        "1.20",
        "-100",
        "-1.00",
        "120",
        "1.20",
        "340",
        "3.40",
        "240",
        "2.40",
      ],
      [
        "'=SUM(A1)",
        "bag",
        "false",
        "1",
        "200",
        "2.00",
        "90",
        "0.90",
        "110",
        "1.10",
        "55",
        "0",
        ...Array.from({ length: 5 }).flatMap(() => ["0", "0.00"]),
        "110",
        "1.10",
      ],
      [
        'Tomaté, "red"',
        "50kg bag",
        "true",
        "11",
        "100",
        "1.00",
        "105",
        "1.05",
        "-5",
        "-0.05",
        "-1",
        "0",
        "200",
        "2.00",
        "120",
        "1.20",
        "-100",
        "-1.00",
        "120",
        "1.20",
        "340",
        "3.40",
        "240",
        "2.40",
      ],
    ]);
  });
});

describe("shrinkage (#60)", () => {
  const section = () =>
    within(screen.getByRole("region", { name: "Items sold" }));

  it("shows zero in every new line when there are no adjustments", async () => {
    serve({
      totals: reportRow({
        shrinkage_damaged: 0,
        shrinkage_missing: 0,
        shrinkage_found: 0,
        shrinkage_other: 0,
        shrinkage: 0,
        profit_after_shrinkage: 690,
      }),
    });
    await open();
    const t = totals();
    for (const label of ["Shrinkage", "Damaged", "Missing", "Found", "Other"])
      expect(t[label]).toBe("GHS 0.00");
    expect(t["Profit after shrinkage"]).toBe("GHS 6.90");
    expect(t["Gross profit"]).toBe("GHS 6.90");
    expect(t["Margin"]).toBe("35.6%");
  });

  it("shows a negative shrinkage as a negative amount", async () => {
    serve({
      totals: reportRow({
        shrinkage_damaged: 0,
        shrinkage_missing: 0,
        shrinkage_found: -300,
        shrinkage_other: 0,
        shrinkage: -300,
        profit_after_shrinkage: 990,
      }),
    });
    await open();
    expect(totals()["Shrinkage"]).toBe("-GHS 3.00");
    expect(totals()["Found"]).toBe("-GHS 3.00");
    expect(totals()["Profit after shrinkage"]).toBe("GHS 9.90");
  });

  it("shows an adjustment-only period as not empty, with its items", async () => {
    serve({
      totals: reportRow({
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
      }),
      chart: [
        bucket("2026-11-18", 0, 0, {
          shrinkage_other: 120,
          shrinkage: 120,
          profit_after_shrinkage: -120,
        }),
      ],
      items: [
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
      ],
    });
    await open();
    expect(anyText("no sales in this period")).toBe(0);
    expect(totals()["Profit after shrinkage"]).toBe("-GHS 1.20");
    expect(cellsOf(section().getAllByRole("row")[1] as HTMLElement)).toEqual([
      "Rice",
      "50kg bag",
      "0",
      "GHS 0.00",
      "GHS 0.00",
      "0.0%",
      "GHS 1.20",
      "-GHS 1.20",
    ]);
  });

  it("keeps sorting on gross profit and margin", async () => {
    serve({
      items: [
        { ...SUGAR, gross_profit: 400, profit_after_shrinkage: 400 },
        RICE,
      ],
    });
    await open();
    await choose("Sort by profit");
    const names = section()
      .getAllByRole("row")
      .slice(1)
      .map((r) => cellsOf(r)[0]);
    expect(names).toEqual(["Rice", "SugarInactive"]);
  });

  it.each([
    ["totals", "shrinkage"],
    ["totals", "profit_after_shrinkage"],
    ["chart", "shrinkage_other"],
    ["items", "shrinkage_found"],
  ])("an answer lacking %s %s is an error", async (which, key) => {
    const drop = (r: RawRow) => {
      const rest = { ...r };
      delete rest[key];
      return rest;
    };
    if (which === "totals") serve({ totals: drop(reportRow()) });
    else if (which === "chart")
      serve({ chart: [drop(bucket("2026-11-03", 1, 1))] });
    else serve({ items: [drop(RICE)] });
    await open();
    expect(screen.getByText("Could not load the report")).toBeInTheDocument();
  });

  it("a non-integer shrinkage is an error", async () => {
    serve({ totals: reportRow({ shrinkage: 1.5 }) });
    await open();
    expect(screen.getByText("Could not load the report")).toBeInTheDocument();
  });
});

describe("print", () => {
  it("has a Print button that prints once", async () => {
    serve();
    await open();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await click("Print");
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("the print header has the range and the period shown", async () => {
    serve();
    const { container } = await open();
    const header = () => container.querySelector(".print-only")?.textContent;
    expect(header()).toBe("Reports" + "2026-11-01 to 2026-11-30, by day");
    await choose("Week");
    expect(header()).toBe("Reports" + "2026-11-01 to 2026-11-30, by week");
    await typeInto("To", "2026-11-15");
    expect(header()).toBe("Reports" + "2026-11-01 to 2026-11-15, by week");
  });

  it("marks the title, the controls and the buttons so the print CSS hides them", async () => {
    serve();
    const { container } = await open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("no-print");
    expect(container.querySelector(".controls")).toHaveClass("no-print");
    expect(
      screen.getByRole("group", { name: "Period" }).closest(".no-print"),
    ).not.toBeNull();
    expect(
      screen.getByRole("group", { name: "Sort" }).closest(".no-print"),
    ).not.toBeNull();
    for (const button of container.querySelectorAll("button"))
      expect(button.closest(".no-print")).not.toBeNull();
  });
});
