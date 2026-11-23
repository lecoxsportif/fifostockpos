import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { newId, shiftRow } from "../../lib/test/backend";
import { runTableSuite } from "../../lib/test/table-suite";
import { settle } from "../../lib/test/ui";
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
const money = (t: string) => Number(t.replace(/\D/g, ""));
const variance = (t: string) =>
  t === "No variance" ? 0 : t.endsWith("short") ? -money(t) : money(t);
const day = (i: number) => new Date(Date.UTC(2026, 9, 1, 6 + i, 0));

runTableSuite({
  name: "Shifts",
  path: "/shifts",
  region: "Shifts",
  view: () => <ShiftsView />,
  seed: (backend) => {
    backend.tables.profiles.push(
      { id: C1, role: "cashier" },
      { id: C2, role: "cashier" },
    );
    for (let i = 1; i <= 60; i++) {
      const open = i % 12 === 0;
      const v = i % 3 === 0 ? 0 : (i % 2 === 0 ? -1 : 1) * i * 10;
      backend.tables.admin_shifts.push(
        shiftRow({
          id: newId(),
          cashier_id: i % 2 === 0 ? C1 : C2,
          opened_at: day(i * 7).toISOString(),
          closed_at: open ? null : day(i * 7 + 5).toISOString(),
          opening_float: 1000 + ((i * 37) % 900),
          expected_cash: open ? null : 20000 + ((i * 91) % 5000),
          counted_cash: open ? null : 20000 + ((i * 53) % 5000),
          cash_variance: open ? null : v,
          card_total: open ? null : (i * 17) % 3000,
          mobile_money_total: open ? null : (i * 29) % 2000,
        }),
      );
    }
  },
  columns: [
    { header: "Cashier" },
    { header: "Opened", key: (t) => Date.parse(t) },
    { header: "Closed", key: (t) => Date.parse(t), empty: "Open" },
    { header: "Opening float", key: money },
    { header: "Expected", key: money, empty: "" },
    { header: "Counted", key: money, empty: "" },
    { header: "Variance", key: variance, empty: "" },
    { header: "Card", key: money, empty: "" },
    { header: "Mobile Money", key: money, empty: "" },
  ],
  idColumn: "Opened",
  defaultSort: { header: "Opened", dir: "descending" },
  restTable: "admin_shifts?select=id,cashier_id",
  filter: {
    apply: async () => {
      fireEvent.change(screen.getByLabelText("Cashier"), {
        target: { value: C1 },
      });
      await settle();
    },
    total: 30,
    sent: `cashier_id=eq.${C1}`,
    address: `cashier=${C1}`,
  },
});
