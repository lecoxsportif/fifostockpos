import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeFlash } from "../../lib/items/flash";
import {
  auditRow,
  batchRow,
  installBackend,
  itemRow,
  type Backend,
} from "../../lib/test/backend";
import { resetStore, store } from "../../lib/test/next-mocks";
import { advance, FAKE, settle } from "../../lib/test/ui";
import { AuditEntry } from "../audit/[id]/audit-entry";
import { AuditView } from "../audit/audit-view";
import { EditItem } from "./[id]/edit-item";
import { ItemsView } from "./items-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

let backend: Backend;

const DUP = "11111111-1111-4111-8111-111111111111";
const KEEP = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const GONE = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  resetStore();
  takeFlash();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  backend.tables.items.push(
    itemRow({ id: DUP, name: "Tomato paste", barcode: "111" }),
    itemRow({ id: KEEP, name: "Tomato paste 400g", barcode: "222" }),
    itemRow({ id: OTHER, name: "Rice", barcode: "333" }),
    itemRow({ id: GONE, name: "Old salt", barcode: "444", active: false }),
  );
  // Four batches of the duplicate: 4 + 6 in stock, one empty, one never approved
  backend.tables.inventory_batches.push(
    batchRow({ item_id: DUP, quantity_remaining: 4 }),
    batchRow({ item_id: DUP, quantity_remaining: 6 }),
    batchRow({ item_id: DUP, quantity_remaining: 0, status: "depleted" }),
    batchRow({ item_id: DUP, quantity_remaining: 3, approved_at: null }),
  );
  backend.tables.purchase_submissions.push(
    { id: "s1", item_id: DUP },
    { id: "s2", item_id: DUP },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const rpcCount = () =>
  backend.rpcCalls.filter((c) => c.name === "admin_merge_items").length;
const openEditor = async (id = DUP) => {
  render(<EditItem id={id} />);
  await settle();
};
const openPicker = async () => {
  await openEditor();
  await click("Merge into another item");
};
const listed = () =>
  screen.getAllByRole("listitem").map((li) => li.textContent);

describe("the Merge into another item button", () => {
  it("is shown on an active, unmerged item", async () => {
    await openEditor();
    expect(
      screen.getByRole("button", { name: "Merge into another item" }),
    ).toBeVisible();
  });

  it("is not shown on an inactive item", async () => {
    await openEditor(GONE);
    expect(screen.getByText("Inactive")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
  });

  it("is not shown on a merged item, which cannot be reactivated either", async () => {
    Object.assign(backend.tables.items[0]!, {
      active: false,
      merged_into: KEEP,
    });
    await openEditor();
    expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
    expect(screen.getByText("Merged into another item")).toBeVisible();
  });
});

describe("choosing the item that stays", () => {
  it("lists only active items other than this one", async () => {
    await openPicker();
    expect(screen.getByLabelText("Merge into")).toBeVisible();
    expect(listed()).toEqual(["Rice (333)", "Tomato paste 400g (222)"]);
  });

  it("searches name or barcode after a 300 ms pause", async () => {
    await openPicker();
    const searches = () =>
      backend.restPaths().filter((p) => p.startsWith("items?"));
    const before = searches().length;
    fireEvent.change(screen.getByLabelText("Merge into"), {
      target: { value: "ric" },
    });
    await advance(299);
    expect(searches().length).toBe(before);
    await advance(1);
    expect(searches().length).toBe(before + 1);
    expect(searches().at(-1)).toContain("active=eq.true");
    expect(listed()).toEqual(["Rice (333)"]);
    // by barcode
    fireEvent.change(screen.getByLabelText("Merge into"), {
      target: { value: "222" },
    });
    await advance(300);
    expect(listed()).toEqual(["Tomato paste 400g (222)"]);
  });

  it("says No items match when nothing is found", async () => {
    await openPicker();
    fireEvent.change(screen.getByLabelText("Merge into"), {
      target: { value: "zzz" },
    });
    await advance(300);
    expect(screen.getByText("No items match")).toBeVisible();
  });

  it("never offers an inactive item, even if it is the only match", async () => {
    await openPicker();
    fireEvent.change(screen.getByLabelText("Merge into"), {
      target: { value: "salt" },
    });
    await advance(300);
    expect(screen.getByText("No items match")).toBeVisible();
  });
});

describe("the confirmation", () => {
  it("shows the four lines and the counts read from the database", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    expect(
      screen.getByText('Merge "Tomato paste" into "Tomato paste 400g"?'),
    ).toBeVisible();
    // 4 batches move; only the approved ones with stock count as units (4 + 6)
    expect(
      screen.getByText(
        '4 batches (10 units in stock) and 2 submissions move to "Tomato paste 400g".',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        '"Tomato paste" is kept but turned off. Past sales stay on "Tomato paste".',
      ),
    ).toBeVisible();
    expect(screen.getByText("This cannot be undone here.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Merge items" })).toBeVisible();
    expect(
      within(screen.getByRole("group", { name: "Confirm merge" })).getByRole(
        "button",
        { name: "Cancel" },
      ),
    ).toBeVisible();
    // Nothing was merged by looking
    expect(rpcCount()).toBe(0);
  });

  it("uses the database, not what the page knew", async () => {
    await openPicker();
    // Another Admin's work lands while the page is open
    backend.tables.purchase_submissions.push({ id: "s3", item_id: DUP });
    await click(/Tomato paste 400g/);
    expect(
      screen.getByText(/10 units in stock\) and 3 submissions move/),
    ).toBeVisible();
  });

  it("Cancel goes back without a request", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    fireEvent.click(
      within(screen.getByRole("group", { name: "Confirm merge" })).getByRole(
        "button",
        { name: "Cancel" },
      ),
    );
    await settle();
    expect(rpcCount()).toBe(0);
    expect(
      screen.getByRole("button", { name: "Merge into another item" }),
    ).toBeVisible();
  });
});

describe("Merge items", () => {
  it("calls the function once, even when pressed twice in one frame", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    const button = screen.getByRole("button", { name: "Merge items" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Merging..." })).toBeDisabled();
    await settle();
    expect(rpcCount()).toBe(1);
    expect(
      backend.rpcCalls.find((c) => c.name === "admin_merge_items")!.body,
    ).toEqual({ p_survivor: KEEP, p_duplicate: DUP });
    expect(store.navigations).toEqual(["/items"]);
    expect(takeFlash()).toBe('Merged "Tomato paste" into "Tomato paste 400g"');
  });

  it("moves the stock; the list then shows the duplicate as Inactive", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    await click("Merge items");
    expect(
      backend.tables.inventory_batches.filter((b) => b.item_id === KEEP),
    ).toHaveLength(4);
    expect(
      backend.tables.purchase_submissions.every((s) => s.item_id === KEEP),
    ).toBe(true);
    cleanup();
    render(<ItemsView />);
    await settle();
    const row = (name: string) =>
      screen.getByText(name, { selector: "td" }).closest("tr")!.textContent;
    expect(row("Tomato paste")).toContain("Inactive");
    expect(row("Tomato paste 400g")).toContain("Active");
  });

  it("explains a refusal in words and changes nothing", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    // The survivor was turned off by someone else meanwhile
    backend.tables.items[1]!.active = false;
    await click("Merge items");
    expect(screen.getByRole("alert").textContent).toContain(
      "one of them was merged or turned off by someone else",
    );
    expect(store.navigations).toEqual([]);
    expect(backend.tables.items[0]!.merged_into).toBeUndefined();
    expect(
      backend.tables.inventory_batches.every((b) => b.item_id === DUP),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Merge items" }),
    ).not.toBeDisabled();
  });

  it("explains a refusal for a user who is not an Admin", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    backend.override = (call) =>
      call.url.includes("rpc/admin_merge_items")
        ? { status: 403, body: { code: "42501" } }
        : undefined;
    await click("Merge items");
    expect(screen.getByRole("alert").textContent).toBe(
      "You are not allowed to do this",
    );
    expect(store.navigations).toEqual([]);
  });

  it("keeps the confirmation after a network failure and a retry works", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    let first = true;
    backend.override = (call) => {
      if (!call.url.includes("rpc/admin_merge_items") || !first)
        return undefined;
      first = false;
      return "network";
    };
    await click("Merge items");
    expect(screen.getByRole("alert").textContent).toBe(
      "No answer from the server. Try again.",
    );
    expect(screen.getByRole("button", { name: "Merge items" })).toBeVisible();
    await click("Merge items");
    expect(store.navigations).toEqual(["/items"]);
    expect(backend.tables.items[0]!.merged_into).toBe(KEEP);
  });

  it("treats a retry as done when the first try had landed but its answer was lost", async () => {
    await openPicker();
    await click(/Tomato paste 400g/);
    let first = true;
    backend.override = (call) => {
      if (!call.url.includes("rpc/admin_merge_items") || !first)
        return undefined;
      first = false;
      // The merge happened, the answer did not arrive
      Object.assign(backend.tables.items[0]!, {
        active: false,
        merged_into: KEEP,
      });
      return "network";
    };
    await click("Merge items");
    expect(screen.getByRole("alert")).toBeVisible();
    await click("Merge items");
    expect(store.navigations).toEqual(["/items"]);
    expect(takeFlash()).toBe('Merged "Tomato paste" into "Tomato paste 400g"');
  });
});

describe("the audit log", () => {
  const entry = () =>
    auditRow({
      action: "items_merged",
      target_type: "item",
      target_id: KEEP,
      before: {
        survivor: { name: "Tomato paste 400g" },
        duplicate: { name: "Tomato paste" },
        batch_ids: ["b1", "b2"],
        submission_ids: ["s1"],
      },
      after: {
        survivor: { name: "Tomato paste 400g" },
        duplicate: { name: "Tomato paste" },
        batches_moved: 2,
        submissions_moved: 1,
      },
    });

  it("lists the entry as Items merged with both names and the counts", async () => {
    backend.tables.admin_audit_log.push(entry());
    render(<AuditView />);
    await settle();
    expect(screen.getAllByText("Items merged").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        'Merged "Tomato paste" into "Tomato paste 400g" (2 batches, 1 submissions)',
      ),
    ).toBeVisible();
  });

  it("shows the entry page with the action and both items", async () => {
    const row = entry();
    backend.tables.admin_audit_log.push(row);
    render(<AuditEntry id={String(row.id)} />);
    await settle();
    expect(screen.getByText("Items merged")).toBeVisible();
    expect(
      screen.getByText(/Merged "Tomato paste" into "Tomato paste 400g"/),
    ).toBeVisible();
  });
});
