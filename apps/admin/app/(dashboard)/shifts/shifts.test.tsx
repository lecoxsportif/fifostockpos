import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installBackend,
  newId,
  shiftRow,
  type Backend,
} from "../../lib/test/backend";
import { resetStore } from "../../lib/test/next-mocks";
import { FAKE, settle } from "../../lib/test/ui";
import { ShiftDetail } from "./[id]/shift-detail";
import { ShiftsView } from "./shifts-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const C1 = "c0ffee01-0000-4000-8000-000000000001";
const C2 = "c0ffee02-0000-4000-8000-000000000002";
const SHIFT = "5a5a5a5a-0000-4000-8000-000000000000";

let backend: Backend;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  window.history.replaceState(null, "", "/shifts");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

const lastRead = () =>
  backend
    .restPaths()
    .filter((p) => p.startsWith("admin_shifts?select=id,cashier_id"))
    .at(-1)!;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function openList() {
  render(<ShiftsView />);
  await settle();
}

const bodyRows = () =>
  within(screen.getByRole("region", { name: "Shifts" }))
    .getAllByRole("row")
    .slice(1);
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((c) => c.textContent);

describe("the shift list", () => {
  it("reads the view admin_shifts and never the table shifts", async () => {
    backend.tables.admin_shifts.push(shiftRow());
    await openList();
    const paths = backend.restPaths();
    expect(paths.some((p) => p.startsWith("admin_shifts?"))).toBe(true);
    expect(paths.some((p) => /^shifts[?/]/.test(p))).toBe(false);
    expect(lastRead()).toContain(
      "order=opened_at.desc.nullslast,id.asc&limit=25&offset=0",
    );
  });

  it("shows the columns, money through formatGhs and a link to the detail", async () => {
    const row = shiftRow({
      id: SHIFT,
      cashier_id: C1,
      opened_at: "2026-11-16T08:00:00+00:00",
      closed_at: "2026-11-16T17:00:00+00:00",
      opening_float: 5000,
      expected_cash: 20000,
      counted_cash: 20000,
      cash_variance: 0,
      card_total: 3000,
      mobile_money_total: 1000,
    });
    backend.tables.admin_shifts.push(row);
    await openList();
    const region = screen.getByRole("region", { name: "Shifts" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent!.replace(/ \(.*\)$/, "")),
    ).toEqual([
      "Cashier",
      "Opened",
      "Closed",
      "Opening float",
      "Expected",
      "Counted",
      "Variance",
      "Card",
      "Mobile Money",
    ]);
    expect(cellsOf(bodyRows()[0]!)).toEqual([
      "Cashier c0ffee01",
      "16 Nov 2026, 21:00",
      "17 Nov 2026, 06:00",
      "GHS 50.00",
      "GHS 200.00",
      "GHS 200.00",
      "No variance",
      "GHS 30.00",
      "GHS 10.00",
    ]);
    expect(
      screen.getByRole("link", { name: "Cashier c0ffee01" }),
    ).toHaveAttribute("href", `/shifts/${SHIFT}`);
    expect(bodyRows()[0]).not.toHaveClass("row-flagged");
  });

  it("words and highlights a short and an over shift, with the words always shown", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({
        cash_variance: -1000,
        opened_at: "2026-11-16T08:00:00+00:00",
      }),
      shiftRow({ cash_variance: 500, opened_at: "2026-11-15T08:00:00+00:00" }),
    );
    await openList();
    const [short, over] = bodyRows();
    expect(cellsOf(short!)[6]).toBe("GHS 10.00 short");
    expect(cellsOf(over!)[6]).toBe("GHS 5.00 over");
    expect(short).toHaveClass("row-flagged");
    expect(over).toHaveClass("row-flagged");
  });

  it("shows only the opening float for an open shift, without highlight", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({
        closed_at: null,
        expected_cash: null,
        counted_cash: null,
        cash_variance: null,
        card_total: null,
        mobile_money_total: null,
      }),
    );
    await openList();
    const cells = cellsOf(bodyRows()[0]!);
    expect(cells[2]).toBe("Open");
    expect(cells[3]).toBe("GHS 50.00");
    expect(cells.slice(4)).toEqual(["", "", "", "", ""]);
    expect(bodyRows()[0]).not.toHaveClass("row-flagged");
  });

  it("says Updated after close for a recalculated shift", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({ recalculated_at: "2026-11-17T09:00:00+00:00" }),
    );
    await openList();
    expect(screen.getByText("Updated after close")).toBeInTheDocument();
  });

  it("says Details unavailable in the cell of a malformed value only", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({ expected_cash: "lots", counted_cash: 20000 }),
    );
    await openList();
    const cells = cellsOf(bodyRows()[0]!);
    expect(cells[4]).toBe("Details unavailable");
    expect(cells[5]).toBe("GHS 200.00");
    expect(cells.filter((c) => c === "Details unavailable")).toHaveLength(1);
  });

  it("says no shifts found when there are none", async () => {
    await openList();
    expect(screen.getByText("no shifts found")).toBeInTheDocument();
  });
});

describe("the shift filters", () => {
  it("lists every cashier, active or not, from profiles", async () => {
    backend.tables.profiles.push(
      { id: C1, role: "cashier", created_at: "2026-10-01" },
      { id: C2, role: "cashier", created_at: "2026-10-02" },
      { id: newId(), role: "buyer" },
    );
    await openList();
    const options = within(screen.getByLabelText("Cashier"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual([
      "All cashiers",
      "Cashier c0ffee01",
      "Cashier c0ffee02",
    ]);
    expect(backend.restPaths().find((p) => p.startsWith("profiles?"))).toBe(
      "profiles?select=id&role=eq.cashier&order=created_at.asc,id.asc",
    );
  });

  it("filters by cashier", async () => {
    backend.tables.profiles.push({ id: C1, role: "cashier" });
    backend.tables.admin_shifts.push(
      shiftRow({ cashier_id: C1 }),
      shiftRow({ cashier_id: C2, opened_at: "2026-11-15T08:00:00+00:00" }),
    );
    await openList();
    expect(bodyRows()).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Cashier"), {
      target: { value: C1 },
    });
    await settle();
    expect(bodyRows()).toHaveLength(1);
    expect(cellsOf(bodyRows()[0]!)[0]).toBe("Cashier c0ffee01");
  });

  it("counts whole days in UTC, inclusive: 23:30 on the To date is in, midnight after is out", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({ opened_at: "2026-11-15T23:59:00+00:00" }),
      shiftRow({ opened_at: "2026-11-16T00:00:00+00:00" }),
      shiftRow({ opened_at: "2026-11-16T23:30:00+00:00" }),
      shiftRow({ opened_at: "2026-11-17T00:00:00+00:00" }),
    );
    await openList();
    type("From", "2026-11-16");
    type("To", "2026-11-16");
    await settle();
    expect(lastRead()).toContain("opened_at=gte.2026-11-16T00:00:00Z");
    expect(lastRead()).toContain("opened_at=lt.2026-11-17T00:00:00Z");
    expect(bodyRows()).toHaveLength(2);
    expect(
      screen.getByText("Days are counted in Ghana time (UTC)."),
    ).toBeInTheDocument();
  });

  it("works with one end only", async () => {
    backend.tables.admin_shifts.push(
      shiftRow({ opened_at: "2026-11-10T08:00:00+00:00" }),
      shiftRow({ opened_at: "2026-11-20T08:00:00+00:00" }),
    );
    await openList();
    type("From", "2026-11-15");
    await settle();
    expect(bodyRows()).toHaveLength(1);
    type("From", "");
    type("To", "2026-11-15");
    await settle();
    expect(lastRead()).not.toContain("opened_at=gte");
    expect(bodyRows()).toHaveLength(1);
    expect(cellsOf(bodyRows()[0]!)[1]).toBe("10 Nov 2026, 21:00");
  });

  it.each(["2026-02-30", "16/11/2026", "2026-1-1"])(
    "says Enter the date as YYYY-MM-DD for %s and leaves the list alone",
    async (text) => {
      backend.tables.admin_shifts.push(shiftRow());
      await openList();
      const reads = backend.restPaths().length;
      type("From", text);
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Enter the date as YYYY-MM-DD",
      );
      expect(backend.restPaths()).toHaveLength(reads);
      expect(bodyRows()).toHaveLength(1);
    },
  );

  it("says The end date is before the start date and leaves the list alone", async () => {
    backend.tables.admin_shifts.push(shiftRow());
    await openList();
    type("From", "2026-11-16");
    await settle();
    const reads = backend.restPaths().length;
    type("To", "2026-11-15");
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The end date is before the start date",
    );
    expect(backend.restPaths()).toHaveLength(reads);
  });

  it("Clear filters empties the dates too", async () => {
    await openList();
    type("From", "2026-11-16");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await settle();
    expect(screen.getByLabelText("From")).toHaveValue("");
  });
});

// ---- the detail page ---------------------------------------------------------

const sale = (i: number, over: Record<string, unknown> = {}) => ({
  id: newId(),
  shift_id: SHIFT,
  device_time: new Date(Date.UTC(2026, 10, 16, 8, i)).toISOString(),
  payment_method: "cash",
  payment_reference: null,
  sale_lines: [
    {
      id: newId(),
      quantity: 2,
      charged_unit_price: 550,
      items: { name: "Rice" },
    },
  ],
  ...over,
});

const refund = (i: number, over: Record<string, unknown> = {}) => ({
  id: newId(),
  cashier_id: C1,
  device_time: new Date(Date.UTC(2026, 10, 16, 9, i)).toISOString(),
  quantity: 1,
  refund_method: "mobile_money",
  reason: "Damaged",
  sale_lines: { charged_unit_price: 550, items: { name: "Rice" } },
  ...over,
});

const seedShift = (over: Record<string, unknown> = {}) =>
  backend.tables.admin_shifts.push(
    shiftRow({
      id: SHIFT,
      cashier_id: C1,
      opened_at: "2026-11-16T08:00:00+00:00",
      closed_at: "2026-11-16T17:00:00+00:00",
      ...over,
    }),
  );

async function openDetail(id = SHIFT) {
  render(<ShiftDetail id={id} />);
  await settle();
}

describe("the shift detail", () => {
  it("says This shift could not be found for an unknown id, and for a non-UUID with no request", async () => {
    await openDetail(newId());
    expect(
      screen.getByText("This shift could not be found"),
    ).toBeInTheDocument();
    document.body.innerHTML = "";
    const calls = backend.apiCalls.length;
    render(<ShiftDetail id="nope" />);
    expect(
      screen.getByText("This shift could not be found"),
    ).toBeInTheDocument();
    expect(backend.apiCalls).toHaveLength(calls);
  });

  it("shows the shift fields, highlighted when there is a variance", async () => {
    seedShift({
      cash_variance: -1000,
      expected_cash: 20000,
      counted_cash: 19000,
    });
    await openDetail();
    const fields = screen.getByRole("region", { name: "Shift" });
    expect(within(fields).getByText("Cashier c0ffee01")).toBeInTheDocument();
    expect(within(fields).getByText("GHS 10.00 short")).toBeInTheDocument();
    expect(within(fields).getByText("GHS 200.00")).toBeInTheDocument();
    expect(fields).toHaveClass("card-flagged");
  });

  it("shows sales with their lines, line totals, payment reference, and Lines not received yet", async () => {
    seedShift();
    backend.tables.sales.push(
      sale(1, { payment_method: "mobile_money", payment_reference: "MM-123" }),
      sale(2, { sale_lines: [] }),
      sale(3, { shift_id: newId() }),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "Sales" });
    const rows = within(region).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(cellsOf(rows[0]!)).toEqual([
      "16 Nov 2026, 21:01",
      "mobile money",
      "MM-123",
      "Rice x 2 at GHS 5.50 = GHS 11.00",
    ]);
    expect(cellsOf(rows[1]!)[3]).toBe("Lines not received yet");
    expect(backend.restPaths().find((p) => p.startsWith("sales?"))).toContain(
      `shift_id=eq.${SHIFT}`,
    );
  });

  it("shows the refunds of this shift: from its opening to the next shift of the cashier", async () => {
    seedShift();
    backend.tables.admin_shifts.push(
      shiftRow({ cashier_id: C1, opened_at: "2026-11-16T18:00:00+00:00" }),
      shiftRow({ cashier_id: C2, opened_at: "2026-11-16T08:30:00+00:00" }),
    );
    backend.tables.refunds.push(
      refund(1),
      refund(2, { device_time: "2026-11-16T07:59:00+00:00" }),
      refund(3, { device_time: "2026-11-16T18:00:00+00:00" }),
      refund(4, { cashier_id: C2 }),
    );
    await openDetail();
    const region = screen.getByRole("region", { name: "Refunds" });
    const rows = within(region).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(cellsOf(rows[0]!)).toEqual([
      "16 Nov 2026, 22:01",
      "Rice",
      "1",
      "mobile money",
      "Damaged",
      "GHS 5.50",
    ]);
  });

  it("shows every refund after the opening when there is no later shift", async () => {
    seedShift();
    backend.tables.refunds.push(
      refund(1),
      refund(2, { device_time: "2026-12-30T10:00:00+00:00" }),
    );
    await openDetail();
    expect(
      within(screen.getByRole("region", { name: "Refunds" })).getAllByRole(
        "row",
      ),
    ).toHaveLength(3);
  });

  it("says No sales and No refunds", async () => {
    seedShift();
    await openDetail();
    expect(screen.getByText("No sales")).toBeInTheDocument();
    expect(screen.getByText("No refunds")).toBeInTheDocument();
  });

  it("pages and sorts the sales by Time only, 25 per page, with the sort kept in the address", async () => {
    seedShift();
    for (let i = 0; i < 60; i++) backend.tables.sales.push(sale(i));
    await openDetail();
    const region = () => screen.getByRole("region", { name: "Sales" });
    const times = () =>
      within(region())
        .getAllByRole("row")
        .slice(1)
        .map((r) => cellsOf(r)[0]);
    expect(times()).toHaveLength(25);
    expect(screen.getByText("Showing 1-25 of 60")).toBeInTheDocument();
    // Only Time is a sort button in the two tables
    expect(within(region()).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(region()).getByRole("button", { name: /Time/ }));
    await settle();
    expect(window.location.search).toContain("sales_sort=time");
    expect(window.location.search).toContain("sales_dir=desc");
    expect(window.location.search).not.toContain("refunds_");
    expect(times()[0]).toBe("16 Nov 2026, 21:59");
    fireEvent.click(screen.getAllByRole("button", { name: "Next" })[0]!);
    await settle();
    expect(window.location.search).toContain("sales_page=2");
    expect(screen.getByText("Showing 26-50 of 60")).toBeInTheDocument();
  });

  it("says Could not load sales with Retry, and leaves the rest of the page", async () => {
    seedShift();
    backend.tables.refunds.push(refund(1));
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/sales?")
        ? { status: 500, body: {} }
        : undefined;
    await openDetail();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load sales");
    expect(screen.getByText("Cashier c0ffee01")).toBeInTheDocument();
    expect(screen.getByText("Damaged")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(screen.getByText("No sales")).toBeInTheDocument();
  });

  it("makes only GET requests and has no control that edits anything", async () => {
    seedShift();
    backend.tables.sales.push(sale(1));
    backend.tables.refunds.push(refund(1));
    await openDetail();
    expect(backend.fake.callsTo("rest").every((c) => c.method === "GET")).toBe(
      true,
    );
    expect(backend.writes).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /edit|delete|save/i }),
    ).toBeNull();
  });
});

describe("the shift list controls", () => {
  it("makes only GET requests", async () => {
    backend.tables.admin_shifts.push(shiftRow());
    await openList();
    expect(backend.fake.callsTo("rest").every((c) => c.method === "GET")).toBe(
      true,
    );
  });
});
