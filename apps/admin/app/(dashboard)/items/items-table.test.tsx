import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { itemRow, newId } from "../../lib/test/backend";
import { settle } from "../../lib/test/ui";
import { runTableSuite } from "../../lib/test/table-suite";
import { ItemsView } from "./items-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const pad = (n: number) => String(n).padStart(2, "0");
const ROLES = [null, "admin", "buyer", "cashier"] as const;

runTableSuite({
  name: "Items",
  path: "/items",
  region: "Items",
  view: () => <ItemsView />,
  seed: (backend) => {
    for (let i = 1; i <= 60; i++) {
      const role = ROLES[i % 4]!;
      backend.tables.items.push(
        itemRow({
          id: newId(),
          name: `Item ${pad(i)}`,
          unit: `unit ${(i * 7) % 5}`,
          barcode: i % 4 === 0 ? null : `BC-${pad((i * 13) % 61)}`,
          reorder_threshold: (i * 3) % 17,
          target_stock: 20 + ((i * 5) % 11),
          active: i % 2 === 1,
          created_by:
            role === null ? null : "9a8b7c6d-0000-4000-8000-000000000000",
          creator: role === null ? null : { role },
        }),
      );
    }
  },
  columns: [
    { header: "Name" },
    { header: "Unit" },
    { header: "Barcode", empty: "none" },
    { header: "Reorder at", key: Number },
    { header: "Target", key: Number },
    { header: "Status" },
    { header: "Created by", empty: "Not recorded" },
  ],
  idColumn: "Name",
  defaultSort: { header: "Name", dir: "ascending" },
  restTable: "items?",
  filter: {
    apply: async () => {
      fireEvent.change(screen.getByLabelText("Status"), {
        target: { value: "inactive" },
      });
      await settle();
    },
    total: 30,
    sent: "active=eq.false",
    address: "status=inactive",
  },
});
