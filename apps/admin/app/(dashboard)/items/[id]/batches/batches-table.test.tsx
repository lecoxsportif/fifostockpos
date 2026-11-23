import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { batchRow, itemRow, newId } from "../../../../lib/test/backend";
import { runTableSuite } from "../../../../lib/test/table-suite";
import { settle } from "../../../../lib/test/ui";
import { BatchesView } from "./batches-view";

vi.mock(
  "next/headers",
  async () => (await import("../../../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../../../lib/test/next-mocks")).navigationMock,
);

const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const RANK: Record<string, number> = { Queued: 0, Active: 1, Depleted: 2 };
const when = (i: number) => new Date(Date.UTC(2026, 9, 1, 8, i)).toISOString();
const money = (t: string) => Number(t.replace(/\D/g, ""));

runTableSuite({
  name: "Batches",
  path: `/items/${ITEM_ID}/batches`,
  region: "Batches",
  view: () => <BatchesView id={ITEM_ID} />,
  seed: (backend) => {
    backend.tables.items.push(itemRow({ id: ITEM_ID, name: "Rice" }));
    // 60 live batches (5 never approved) and 30 depleted ones
    for (let i = 1; i <= 60; i++) {
      const approved = i > 5;
      backend.tables.inventory_batches.push(
        batchRow({
          id: newId(),
          item_id: ITEM_ID,
          cost_price: 100 + ((i * 37) % 400),
          selling_price: 500 + ((i * 53) % 300),
          quantity_purchased: 100 + (i % 7),
          quantity_remaining: ((i * 11) % 90) + 1,
          status: approved ? (i % 2 === 0 ? "active" : "queued") : "queued",
          approved_at: approved ? when(i) : null,
        }),
      );
    }
    for (let i = 1; i <= 30; i++)
      backend.tables.inventory_batches.push(
        batchRow({
          id: newId(),
          item_id: ITEM_ID,
          quantity_remaining: 0,
          status: "depleted",
          approved_at: when(100 + i),
        }),
      );
  },
  columns: [
    { header: "Batch" },
    { header: "Status", key: (t) => RANK[t]! },
    {
      header: "Approved",
      key: (t) => Date.parse(t),
      empty: "Not approved yet",
    },
    { header: "Cost", key: money },
    { header: "Selling price", key: money },
    { header: "Purchased", key: Number },
    { header: "Remaining", key: Number },
  ],
  idColumn: "Batch",
  defaultSort: { header: "Approved", dir: "ascending" },
  restTable: "inventory_batches?select=id,cost_price",
  filter: {
    apply: async () => {
      fireEvent.change(screen.getByLabelText("Show"), {
        target: { value: "depleted" },
      });
      await settle();
    },
    total: 30,
    sent: "status=eq.depleted",
    address: "status=depleted",
  },
});
