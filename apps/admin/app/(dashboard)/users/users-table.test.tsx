import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { newId, userRow } from "../../lib/test/backend";
import { runTableSuite } from "../../lib/test/table-suite";
import { settle } from "../../lib/test/ui";
import { UsersView } from "./users-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const pad = (n: number) => String(n).padStart(2, "0");
const ROLES = ["admin", "buyer", "cashier", null] as const;

runTableSuite({
  name: "Users",
  path: "/users",
  region: "Users",
  clientSide: true,
  view: () => <UsersView />,
  seed: (backend) => {
    for (let i = 1; i <= 60; i++)
      backend.users.push(
        userRow({
          id: newId(),
          email: `user-${pad(i)}@example.test`,
          role: ROLES[i % 4]!,
          active: i % 3 !== 0 ? true : false,
          created_at:
            i % 10 === 0
              ? null
              : new Date(Date.UTC(2026, 9, 1, 8, i * 5)).toISOString(),
        }),
      );
  },
  columns: [
    { header: "Email" },
    { header: "Role", empty: "No role" },
    { header: "Status" },
    { header: "Created", key: (t) => Date.parse(t), empty: "" },
  ],
  idColumn: "Email",
  defaultSort: { header: "Status", dir: "ascending" },
  restTable: "",
  filter: {
    apply: async () => {
      fireEvent.change(screen.getByLabelText("Status"), {
        target: { value: "active" },
      });
      await settle();
    },
    total: 40,
    sent: "",
    address: "status=active",
  },
});
