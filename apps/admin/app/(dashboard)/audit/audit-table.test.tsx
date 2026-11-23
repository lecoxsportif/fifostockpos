import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { ACTION_LABEL } from "../../lib/audit/model";
import { auditRow, newId } from "../../lib/test/backend";
import { runTableSuite } from "../../lib/test/table-suite";
import { settle } from "../../lib/test/ui";
import { AuditView } from "./audit-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const pad = (n: number) => String(n).padStart(2, "0");
const OTHER = [
  "submission_approved",
  "submission_rejected",
  "flag_resolved",
  "user_created",
  "user_role_changed",
  "user_deactivated",
  "user_reactivated",
] as const;
const KEY_OF = Object.fromEntries(
  Object.entries(ACTION_LABEL).map(([key, label]) => [label, key]),
);
const TARGET: Record<string, string> = {
  submission_approved: "submission",
  submission_rejected: "submission",
  stock_adjusted: "batch",
  flag_resolved: "flag",
};

runTableSuite({
  name: "Audit",
  path: "/audit",
  region: "Audit log",
  view: () => <AuditView />,
  seed: (backend) => {
    for (let i = 1; i <= 60; i++) {
      // Half of the entries are stock adjustments, the rest cycle through the others
      const action = i % 2 === 0 ? "stock_adjusted" : OTHER[(i >> 1) % 7]!;
      const type = TARGET[action] ?? "user";
      backend.tables.admin_audit_log.push(
        auditRow({
          id: newId(),
          actor_id: newId(),
          actor_email: `actor-${pad((i * 7) % 61)}@example.test`,
          action,
          target_type: type,
          target_id: newId(),
          target_email:
            type === "user" ? `target-${pad((i * 11) % 61)}@x.com` : null,
          created_at: new Date(Date.UTC(2026, 9, 1, 8, i * 3)).toISOString(),
        }),
      );
    }
  },
  columns: [
    { header: "Time", key: (t) => Date.parse(t) },
    { header: "Actor" },
    { header: "Action", key: (t) => KEY_OF[t]! },
    { header: "Target" },
  ],
  idColumn: "Time",
  defaultSort: { header: "Time", dir: "descending" },
  restTable: "admin_audit_log?select=",
  filter: {
    apply: async () => {
      fireEvent.change(screen.getByLabelText("Action"), {
        target: { value: "stock_adjusted" },
      });
      await settle();
    },
    total: 30,
    sent: "action=eq.stock_adjusted",
    address: "action=stock_adjusted",
  },
});
