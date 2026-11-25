import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_TOKEN,
  installBackend,
  lowRow,
  reportRow,
  shoppingRow,
  type Backend,
} from "../../lib/test/backend";
import { resetStore } from "../../lib/test/next-mocks";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

let backend: Backend;

beforeEach(() => {
  resetStore();
  backend = installBackend();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const dataCalls = () => backend.fake.callsTo("rest").length;
const viewPaths = (view: string) =>
  backend.restPaths().filter((p) => p.startsWith(view));
const ID = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

describe("GET /api/admin/stock/low", () => {
  it("reads admin_low_stock in name order and answers the rows", async () => {
    backend.lowStock = [
      lowRow({
        id: ID(2),
        name: "Sugar",
        total_stock: 0,
        reorder_threshold: 4,
      }),
      lowRow({ id: ID(1), name: "Rice" }),
    ];
    const res = await fetch("/api/admin/stock/low");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as { rows: { name: string }[] };
    expect(body.rows.map((r) => r.name)).toEqual(["Rice", "Sugar"]);
    expect(viewPaths("admin_low_stock")).toEqual([
      "admin_low_stock?select=id,name,unit,total_stock,reorder_threshold&order=name.asc,id.asc&limit=1000&offset=0",
    ]);
  });

  it("reads pages of 1000 until a page has fewer rows (1001 rows, two requests)", async () => {
    backend.lowStock = Array.from({ length: 1001 }, (_, i) =>
      lowRow({ id: ID(i + 1), name: `Item ${String(i).padStart(4, "0")}` }),
    );
    const res = await fetch("/api/admin/stock/low");
    const body = (await res.json()) as { rows: unknown[] };
    expect(body.rows).toHaveLength(1001);
    expect(viewPaths("admin_low_stock").map((p) => p.split("&").pop())).toEqual(
      ["offset=0", "offset=1000"],
    );
  });

  it("stops when the list ends exactly at a page border (the 416 of PostgREST)", async () => {
    backend.lowStock = Array.from({ length: 1000 }, (_, i) =>
      lowRow({ id: ID(i + 1), name: `Item ${String(i).padStart(4, "0")}` }),
    );
    const res = await fetch("/api/admin/stock/low");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rows: unknown[] }).rows).toHaveLength(1000);
  });

  it.each([
    ["a body that is not an array", {}],
    ["a row with a decimal stock", [lowRow({ total_stock: 1.5 })]],
    ["a row without a name", [{ ...lowRow(), name: undefined }]],
  ])("answers bad_response for %s, never a half list", async (_n, body) => {
    backend.override = (call) =>
      call.url.includes("admin_low_stock") ? { status: 200, body } : undefined;
    const res = await fetch("/api/admin/stock/low");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ kind: "bad_response" });
  });

  it("answers a database error as server with its code", async () => {
    backend.override = () => ({ status: 500, body: { code: "XX000" } });
    const res = await fetch("/api/admin/stock/low");
    expect(await res.json()).toEqual({ kind: "server", code: "XX000" });
  });
});

describe("GET /api/admin/stock/shopping", () => {
  it("reads admin_shopping_list with the phone's request", async () => {
    backend.shopping = [shoppingRow({ name: "Rice" })];
    const res = await fetch("/api/admin/stock/shopping");
    expect(((await res.json()) as { rows: unknown[] }).rows).toEqual([
      expect.objectContaining({ name: "Rice", quantityNeeded: 6 }),
    ]);
    expect(viewPaths("admin_shopping_list")).toEqual([
      "admin_shopping_list?select=id,name,unit,total_stock,target_stock,quantity_needed&order=name.asc,id.asc&limit=1000&offset=0",
    ]);
  });

  it("loads more than 1000 rows in two requests", async () => {
    backend.shopping = Array.from({ length: 1001 }, (_, i) =>
      shoppingRow({
        id: ID(i + 1),
        name: `Item ${String(i).padStart(4, "0")}`,
      }),
    );
    const body = (await (await fetch("/api/admin/stock/shopping")).json()) as {
      rows: unknown[];
    };
    expect(body.rows).toHaveLength(1001);
    expect(viewPaths("admin_shopping_list")).toHaveLength(2);
  });
});

const REPORT = "/api/admin/reports?from=2026-11-01&to=2026-11-30";
const ITEM = {
  item_id: ID(9),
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

describe("GET /api/admin/reports", () => {
  it("makes the three calls of the phone and answers them together", async () => {
    backend.report = {
      totals: reportRow(),
      chart: [
        reportRow({ period_start: "2026-11-03", period_end: "2026-11-03" }),
      ],
      items: [ITEM],
    };
    const res = await fetch(`${REPORT}&period=week`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      totals: { revenue: number };
      chart: unknown[];
      items: unknown[];
    };
    expect(body.totals.revenue).toBe(1940);
    expect(body.chart).toHaveLength(1);
    expect(body.items).toHaveLength(1);
    expect(backend.rpcCalls).toEqual([
      {
        name: "admin_profit_report",
        body: {
          period: "range",
          start_date: "2026-11-01",
          end_date: "2026-11-30",
        },
      },
      {
        name: "admin_profit_report",
        body: {
          period: "week",
          start_date: "2026-11-01",
          end_date: "2026-11-30",
        },
      },
      {
        name: "admin_profit_report_items",
        body: { start_date: "2026-11-01", end_date: "2026-11-30" },
      },
    ]);
    expect(text).not.toContain(ADMIN_TOKEN);
  });

  it("part=chart asks for the chart only", async () => {
    await fetch(`${REPORT}&period=month&part=chart`);
    expect(backend.rpcCalls).toEqual([
      {
        name: "admin_profit_report",
        body: {
          period: "month",
          start_date: "2026-11-01",
          end_date: "2026-11-30",
        },
      },
    ]);
  });

  it.each([
    ["no dates", "/api/admin/reports?period=day"],
    ["an empty date", "/api/admin/reports?from=&to=2026-11-30&period=day"],
    [
      "a day that does not exist",
      `${REPORT.replace("2026-11-01", "2026-02-30")}&period=day`,
    ],
    [
      "a text that is not a date",
      `${REPORT.replace("2026-11-01", "tomorrow")}&period=day`,
    ],
    [
      "an end before the start",
      "/api/admin/reports?from=2026-11-30&to=2026-11-01&period=day",
    ],
    [
      "a date before 2000",
      "/api/admin/reports?from=1999-12-31&to=2000-01-02&period=day",
    ],
    [
      "a date after 2100",
      "/api/admin/reports?from=2100-12-30&to=2101-01-01&period=day",
    ],
    [
      "more than 1000 days",
      "/api/admin/reports?from=2026-01-01&to=2028-09-27&period=day",
    ],
    ["no period", REPORT],
    ["the period range", `${REPORT}&period=range`],
    ["an unknown period", `${REPORT}&period=year`],
    ["an unknown part", `${REPORT}&period=day&part=items`],
  ])(
    "%s is refused with 22023 and nothing reaches the database",
    async (_n, url) => {
      const res = await fetch(url);
      expect(await res.json()).toEqual({ kind: "server", code: "22023" });
      expect(dataCalls()).toBe(0);
    },
  );

  it("accepts From equal to To and exactly 1000 days", async () => {
    expect(
      (
        await fetch(
          "/api/admin/reports?from=2026-11-05&to=2026-11-05&period=day",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(
          "/api/admin/reports?from=2026-01-01&to=2028-09-26&period=day",
        )
      ).status,
    ).toBe(200);
  });

  it.each([
    ["null", null],
    ["a string", "1000"],
    ["a fraction", 10.5],
  ])(
    "a money value that is %s makes the whole answer bad_response",
    async (_n, v) => {
      backend.report = {
        totals: reportRow({ revenue: v }),
        chart: [],
        items: [ITEM],
      };
      const res = await fetch(`${REPORT}&period=day`);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ kind: "bad_response" });
    },
  );

  it("one failed call fails the whole answer, with no partial result", async () => {
    backend.override = (call) =>
      call.url.endsWith("rpc/admin_profit_report_items")
        ? { status: 500, body: { code: "XX000" } }
        : undefined;
    const res = await fetch(`${REPORT}&period=day`);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ kind: "server", code: "XX000" });
  });
});
