import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS } from "../../lib/audit/model";
import {
  auditRow,
  installBackend,
  newId,
  type Backend,
} from "../../lib/test/backend";
import { resetStore } from "../../lib/test/next-mocks";
import { FAKE, settle } from "../../lib/test/ui";
import { AuditEntry } from "./[id]/audit-entry";
import { AuditView } from "./audit-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const ID = "11111111-2222-4333-8444-555555555555";

let backend: Backend;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  window.history.replaceState(null, "", "/audit");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

const bodyRows = () =>
  within(screen.getByRole("region", { name: "Audit log" }))
    .getAllByRole("row")
    .slice(1);
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((c) => c.textContent);

async function openList() {
  render(<AuditView />);
  await settle();
}

describe("the audit list", () => {
  it("reads admin_audit_log newest first, with GET only", async () => {
    backend.tables.admin_audit_log.push(auditRow());
    await openList();
    const path = backend
      .restPaths()
      .find((p) => p.startsWith("admin_audit_log?"))!;
    expect(path).toContain(
      "order=created_at.desc.nullslast,id.asc&limit=25&offset=0",
    );
    expect(backend.fake.callsTo("rest").every((c) => c.method === "GET")).toBe(
      true,
    );
    expect(backend.writes).toEqual([]);
  });

  it("shows Time, Actor, Action in words, Target and a View link", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({
        id: ID,
        action: "user_role_changed",
        target_type: "user",
        target_email: "anna@x.com",
        target_id: "cccccccc-0000-4000-8000-000000000000",
        created_at: "2026-11-16T01:05:00+00:00",
      }),
    );
    await openList();
    const region = screen.getByRole("region", { name: "Audit log" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent!.replace(/ \(.*\)$/, "")),
    ).toEqual(["Time", "Actor", "Action", "Target", "Details"]);
    expect(cellsOf(bodyRows()[0]!)).toEqual([
      "16 Nov 2026, 14:05",
      "admin@example.test",
      "Changed role",
      "User anna@x.com",
      "View",
    ]);
    expect(screen.getByRole("link", { name: "View" })).toHaveAttribute(
      "href",
      `/audit/${ID}`,
    );
  });

  it.each([
    ["submission_approved", "Approved submission"],
    ["submission_rejected", "Rejected submission"],
    ["stock_adjusted", "Adjusted stock"],
    ["flag_resolved", "Resolved flag"],
    ["user_created", "Created user"],
    ["user_role_changed", "Changed role"],
    ["user_deactivated", "Deactivated user"],
    ["user_reactivated", "Reactivated user"],
    ["items_merged", "Items merged"],
    ["item_created", "Created item"],
    ["item_updated", "Edited item"],
    ["item_deactivated", "Deactivated item"],
    ["item_reactivated", "Reactivated item"],
    ["something_new", "something_new"],
  ])("writes %s as %s", async (action, words) => {
    backend.tables.admin_audit_log.push(auditRow({ action }));
    await openList();
    expect(cellsOf(bodyRows()[0]!)[2]).toBe(words);
  });

  it("says Deleted user and 8 characters of the id when the actor has no email", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({
        actor_email: null,
        actor_id: "deadbeef-0000-4000-8000-000000000000",
      }),
    );
    await openList();
    expect(cellsOf(bodyRows()[0]!)[1]).toBe("Deleted user deadbeef");
  });

  it("names a target by type and the first 8 characters of its id, a user by email", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({
        target_type: "batch",
        target_id: "1a2b3c4d-0000-4000-8000-000000000000",
      }),
      auditRow({
        target_type: "flag",
        target_id: "2b3c4d5e-0000-4000-8000-000000000000",
        created_at: "2026-11-15T00:00:00+00:00",
      }),
      auditRow({
        target_type: "submission",
        target_id: "3c4d5e6f-0000-4000-8000-000000000000",
        created_at: "2026-11-14T00:00:00+00:00",
      }),
    );
    await openList();
    expect(bodyRows().map((r) => cellsOf(r)[3])).toEqual([
      "Batch 1a2b3c4d",
      "Flag 2b3c4d5e",
      "Submission 3c4d5e6f",
    ]);
  });

  it("filters by action, All plus every action", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({ action: "stock_adjusted" }),
      auditRow({
        action: "flag_resolved",
        created_at: "2026-11-15T00:00:00+00:00",
      }),
    );
    await openList();
    expect(
      within(screen.getByLabelText("Action"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "All",
      "Approved submission",
      "Rejected submission",
      "Adjusted stock",
      "Resolved flag",
      "Created user",
      "Changed role",
      "Deactivated user",
      "Reactivated user",
      "Items merged",
      "Created item",
      "Edited item",
      "Deactivated item",
      "Reactivated item",
      "Changed password",
    ]);
    expect(AUDIT_ACTIONS).toHaveLength(14);
    fireEvent.change(screen.getByLabelText("Action"), {
      target: { value: "flag_resolved" },
    });
    await settle();
    expect(bodyRows()).toHaveLength(1);
    expect(cellsOf(bodyRows()[0]!)[2]).toBe("Resolved flag");
  });

  it("choosing an item action shows only those entries", async () => {
    const mk = (action: string, minute: number) =>
      auditRow({
        id: newId(),
        action,
        target_type: "item",
        after: { name: `Item ${action}` },
        created_at: `2026-11-16T10:0${minute}:00+00:00`,
      });
    backend.tables.admin_audit_log.push(
      mk("item_created", 1),
      mk("item_updated", 2),
      mk("item_deactivated", 3),
      mk("item_reactivated", 4),
      auditRow({
        action: "flag_resolved",
        created_at: "2026-11-15T00:00:00+00:00",
      }),
    );
    await openList();
    for (const [value, words] of [
      ["item_created", "Created item"],
      ["item_updated", "Edited item"],
      ["item_deactivated", "Deactivated item"],
      ["item_reactivated", "Reactivated item"],
    ] as const) {
      fireEvent.change(screen.getByLabelText("Action"), { target: { value } });
      await settle();
      expect(bodyRows()).toHaveLength(1);
      expect(cellsOf(bodyRows()[0]!)[2]).toBe(words);
      expect(cellsOf(bodyRows()[0]!)[3]).toBe(`Item Item ${value}`);
    }
  });

  it("names an item target Item <name>, or Item <8 characters of the id> without a name", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({
        action: "item_updated",
        target_type: "item",
        target_id: "1a2b3c4d-0000-4000-8000-000000000000",
        after: { name: "Tin of milk" },
      }),
      auditRow({
        action: "item_updated",
        target_type: "item",
        target_id: "2b3c4d5e-0000-4000-8000-000000000000",
        after: {},
        created_at: "2026-11-15T00:00:00+00:00",
      }),
    );
    await openList();
    expect(bodyRows().map((r) => cellsOf(r)[3])).toEqual([
      "Item Tin of milk",
      "Item 2b3c4d5e",
    ]);
  });

  it("says No audit entries yet, and No entries of this type under a filter", async () => {
    await openList();
    expect(screen.getByText("No audit entries yet")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Action"), {
      target: { value: "user_created" },
    });
    await settle();
    expect(screen.getByText("No entries of this type")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("says Could not load the audit log with Try again", async () => {
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/admin_audit_log")
        ? { status: 500, body: {} }
        : undefined;
    await openList();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the audit log",
    );
    fail = false;
    backend.tables.admin_audit_log.push(auditRow());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(bodyRows()).toHaveLength(1);
  });

  it("has no form and no button that changes anything", async () => {
    backend.tables.admin_audit_log.push(auditRow());
    await openList();
    expect(document.querySelector("form")).toBeNull();
    const names = screen
      .getAllByRole("button")
      .map((b) => b.textContent!.replace(/ \(.*\)$/, ""));
    for (const n of names)
      expect([
        "Refresh",
        "Clear filters",
        "Time",
        "Actor",
        "Action",
        "Target",
      ]).toContain(n);
  });
});

describe("an audit entry", () => {
  const open = async (id = ID) => {
    render(<AuditEntry id={id} />);
    await settle();
  };

  it("shows actor, action, target, the exact time and the Before and After fields", async () => {
    backend.tables.admin_audit_log.push(
      auditRow({
        id: ID,
        action: "stock_adjusted",
        target_type: "batch",
        target_id: "1a2b3c4d-0000-4000-8000-000000000000",
        before: { quantity_remaining: 4, selling_price: 1500 },
        after: {
          quantity_remaining: 2,
          selling_price: 1500,
          cost_price: 400,
          note: "x",
          ok: true,
        },
        created_at: "2026-11-16T01:05:09+00:00",
      }),
    );
    await open();
    expect(screen.getByText("admin@example.test")).toBeInTheDocument();
    expect(screen.getByText("Adjusted stock")).toBeInTheDocument();
    expect(screen.getByText("Batch 1a2b3c4d")).toBeInTheDocument();
    expect(screen.getByText("16 Nov 2026, 14:05:09")).toBeInTheDocument();
    const before = screen
      .getByRole("heading", { name: "Before" })
      .closest("section")!;
    expect(
      within(before).getByText("quantity_remaining: 4"),
    ).toBeInTheDocument();
    expect(
      within(before).getByText("selling_price: GHS 15.00"),
    ).toBeInTheDocument();
    const after = screen
      .getByRole("heading", { name: "After" })
      .closest("section")!;
    expect(within(after).getByText("cost_price: GHS 4.00")).toBeInTheDocument();
    expect(within(after).getByText("note: x")).toBeInTheDocument();
    expect(within(after).getByText("ok: true")).toBeInTheDocument();
  });

  it("says Nothing before for a null before", async () => {
    backend.tables.admin_audit_log.push(auditRow({ id: ID, before: null }));
    await open();
    expect(screen.getByText("Nothing before")).toBeInTheDocument();
  });

  describe("item entries", () => {
    const ITEM = {
      name: "Tin of milk",
      barcode: null,
      unit: "400g tin",
      reorder_threshold: 12,
      target_stock: 40,
      active: true,
    };
    const section = (h: string) =>
      within(screen.getByRole("heading", { name: h }).closest("section")!);

    it("item_created shows Nothing before and the six fields after as plain values", async () => {
      backend.tables.admin_audit_log.push(
        auditRow({
          id: ID,
          action: "item_created",
          target_type: "item",
          before: null,
          after: ITEM,
        }),
      );
      await open();
      expect(screen.getByText("Created item")).toBeInTheDocument();
      expect(screen.getByText("Item Tin of milk")).toBeInTheDocument();
      expect(screen.getByText("Nothing before")).toBeInTheDocument();
      for (const line of [
        "name: Tin of milk",
        "barcode: null",
        "unit: 400g tin",
        "reorder_threshold: 12",
        "target_stock: 40",
        "active: true",
      ])
        expect(section("After").getByText(line)).toBeInTheDocument();
    });

    it.each([
      [
        "item_updated",
        "Edited item",
        { name: "Tinned milk", reorder_threshold: 15 },
      ],
      ["item_deactivated", "Deactivated item", { active: false }],
      ["item_reactivated", "Reactivated item", { active: true }],
    ])(
      "%s shows Before and After with all six fields",
      async (action, words, change) => {
        const before =
          action === "item_reactivated" ? { ...ITEM, active: false } : ITEM;
        const after = { ...before, ...change };
        backend.tables.admin_audit_log.push(
          auditRow({ id: ID, action, target_type: "item", before, after }),
        );
        await open();
        expect(screen.getByText(words)).toBeInTheDocument();
        for (const [h, o] of [
          ["Before", before],
          ["After", after],
        ] as const)
          for (const [k, v] of Object.entries(o))
            expect(section(h).getByText(`${k}: ${v}`)).toBeInTheDocument();
      },
    );
  });

  it("says This entry no longer exists for an unknown id, with a link back", async () => {
    await open(newId());
    expect(screen.getByText("This entry no longer exists")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to the audit log" }),
    ).toHaveAttribute("href", "/audit");
  });

  it("makes no request for an id that is not a UUID", async () => {
    render(<AuditEntry id="nope" />);
    expect(screen.getByText("This entry no longer exists")).toBeInTheDocument();
    expect(backend.apiCalls).toHaveLength(0);
  });

  it("says Could not load the entry with Retry", async () => {
    backend.tables.admin_audit_log.push(auditRow({ id: ID }));
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/admin_audit_log")
        ? { status: 500, body: {} }
        : undefined;
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the entry",
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(screen.getByText("Adjusted stock")).toBeInTheDocument();
  });

  it("has no form, and only reads", async () => {
    backend.tables.admin_audit_log.push(auditRow({ id: ID }));
    await open();
    expect(document.querySelector("form")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(backend.fake.callsTo("rest").every((c) => c.method === "GET")).toBe(
      true,
    );
  });
});
