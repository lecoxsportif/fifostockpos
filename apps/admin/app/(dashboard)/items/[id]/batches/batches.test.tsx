import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchRow,
  installBackend,
  itemRow,
  newId,
  type Backend,
} from "../../../../lib/test/backend";
import { resetStore } from "../../../../lib/test/next-mocks";
import { advance, FAKE, settle } from "../../../../lib/test/ui";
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
const A = "a1a1a1a1-0000-4000-8000-000000000000";
const B = "b2b2b2b2-0000-4000-8000-000000000000";
const C = "c3c3c3c3-0000-4000-8000-000000000000";
const D = "d4d4d4d4-0000-4000-8000-000000000000";

let backend: Backend;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  window.history.replaceState(null, "", `/items/${ITEM_ID}/batches`);
  backend.tables.items.push(
    itemRow({ id: ITEM_ID, name: "Rice", unit: "50kg bag" }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

const batch = (over: Record<string, unknown> = {}) => {
  const row = batchRow({ item_id: ITEM_ID, ...over });
  backend.tables.inventory_batches.push(row);
  return row;
};

/** Two live batches: A is active with 4 of 10 left, B is queued with 10 of 10. */
const seedTwo = () => {
  batch({
    id: A,
    quantity_remaining: 4,
    quantity_purchased: 10,
    status: "active",
    approved_at: "2026-11-01T10:00:00+00:00",
  });
  batch({
    id: B,
    quantity_remaining: 10,
    quantity_purchased: 10,
    status: "queued",
    approved_at: "2026-11-02T10:00:00+00:00",
  });
};

const open = async (query = "") => {
  window.history.replaceState(null, "", `/items/${ITEM_ID}/batches${query}`);
  render(<BatchesView id={ITEM_ID} />);
  await settle();
};
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const live = () => document.querySelector('[aria-live="polite"]')!;
const lastRead = () =>
  backend
    .restPaths()
    .filter((p) => p.startsWith("inventory_batches?select=id,cost_price"))
    .at(-1)!;
const adjustCalls = () =>
  backend.fake
    .callsTo("rest")
    .filter((c) => c.url.includes("/rpc/adjust_stock"))
    .map((c) => c.body as Record<string, unknown>);

/** Opens the form of a batch and fills the three fields. */
async function fillForm(
  id8: string,
  category: string,
  change: string,
  reason: string,
) {
  await click(`Adjust stock for batch ${id8}`);
  if (category) fireEvent.click(screen.getByLabelText(category));
  type("Change (for example -2 or +5)", change);
  type("Reason", reason);
}

describe("the batches page", () => {
  it("shows the item, the table, the FIFO request and the columns", async () => {
    seedTwo();
    batch({
      quantity_remaining: 3,
      status: "queued",
      approved_at: null,
      cost_price: 0,
      selling_price: 550,
      quantity_purchased: 3,
    });
    await open();
    expect(
      screen.getByRole("heading", { level: 1, name: "Batches" }),
    ).toBeVisible();
    expect(screen.getByText("Rice (50kg bag)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to item" })).toHaveAttribute(
      "href",
      `/items/${ITEM_ID}`,
    );
    const path = lastRead();
    expect(path).toContain(`item_id=eq.${ITEM_ID}&status=neq.depleted`);
    expect(path).toContain("stock_adjustments.order=created_at.desc,id.desc");
    expect(path).toContain(
      "order=approved_at.asc.nullslast,id.asc&limit=25&offset=0",
    );
    const region = screen.getByRole("region", { name: "Batches" });
    const rows = within(region)
      .getAllByRole("row")
      .filter((r) => within(r).queryAllByRole("cell").length > 1)
      .map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      );
    expect(rows).toEqual([
      [
        "a1a1a1a1",
        "Active",
        "1 Nov 2026, 23:00",
        "GHS 4.00",
        "GHS 5.50",
        "10",
        "4",
        "Adjust stock",
      ],
      [
        "b2b2b2b2",
        "Queued",
        "2 Nov 2026, 23:00",
        "GHS 4.00",
        "GHS 5.50",
        "10",
        "10",
        "Adjust stock",
      ],
      [
        expect.any(String),
        "Queued",
        "Not approved yet",
        "GHS 0.00",
        "GHS 5.50",
        "3",
        "3",
        "",
      ],
    ]);
  });

  it("marks an inactive item and says Item not found for an unknown id", async () => {
    backend.tables.items[0]!.active = false;
    await open();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
    document.body.innerHTML = "";
    render(<BatchesView id={newId()} />);
    await settle();
    expect(screen.getByText("Item not found")).toBeInTheDocument();
  });

  it("makes no request for an id that is not a UUID", async () => {
    render(<BatchesView id="nope" />);
    expect(screen.getByText("Item not found")).toBeInTheDocument();
    expect(backend.apiCalls).toHaveLength(0);
  });

  it("filters Live (default), Depleted and All, with their empty texts", async () => {
    await open();
    expect(screen.getByText("No batches with stock")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "depleted" },
    });
    await settle();
    expect(lastRead()).toContain("&status=eq.depleted");
    expect(screen.getByText("No depleted batches")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "all" },
    });
    await settle();
    expect(lastRead()).not.toContain("status=eq.depleted");
    expect(lastRead()).not.toContain("status=neq.depleted");
    expect(screen.getByText("No batches yet")).toBeInTheDocument();
  });

  it("lists the adjustment history newest first under each row, or No adjustments yet", async () => {
    seedTwo();
    backend.tables.inventory_batches[0]!.stock_adjustments = [
      {
        id: newId(),
        quantity_change: -2,
        category: "damaged",
        reason: "Dropped on the floor",
        adjusted_by: "1a2b3c4d-0000-4000-8000-000000000000",
        created_at: "2026-11-16T14:05:00+00:00",
      },
      {
        id: newId(),
        quantity_change: 5,
        category: "found",
        reason: "Counted again",
        adjusted_by: "1a2b3c4d-0000-4000-8000-000000000000",
        created_at: "2026-11-15T09:00:00+00:00",
      },
    ];
    await open();
    expect(screen.getByText("-2 Damaged")).toBeInTheDocument();
    expect(screen.getByText("+5 Found")).toBeInTheDocument();
    expect(
      screen.getByText("Admin 1a2b3c4d, 17 Nov 2026, 03:05"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Reason: Dropped on the floor"),
    ).toBeInTheDocument();
    const entries = screen.getAllByText(/^[-+]\d (Damaged|Found)$/);
    expect(entries.map((e) => e.textContent)).toEqual([
      "-2 Damaged",
      "+5 Found",
    ]);
    expect(screen.getAllByText("No adjustments yet")).toHaveLength(1);
  });

  it("shows no half table for a malformed history row (bad_response)", async () => {
    seedTwo();
    backend.tables.inventory_batches[0]!.stock_adjustments = [{ id: "x" }];
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the batches",
    );
    expect(screen.queryByRole("region", { name: "Batches" })).toBeNull();
  });

  it("offers Adjust stock for every approved batch, live or depleted, and not for a never-approved one", async () => {
    seedTwo();
    batch({
      id: C,
      quantity_remaining: 0,
      status: "depleted",
      approved_at: "2026-10-01T10:00:00+00:00",
    });
    batch({ id: D, approved_at: null, status: "queued" });
    await open("?status=all");
    expect(
      screen.getByRole("button", { name: "Adjust stock for batch a1a1a1a1" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Adjust stock for batch c3c3c3c3" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Adjust stock for batch d4d4d4d4" }),
    ).toBeNull();
  });

  it("keeps one form open at a time: opening another discards the first", async () => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", "Damaged", "-2", "typed");
    await click("Adjust stock for batch b2b2b2b2");
    expect(screen.getAllByRole("form")).toHaveLength(1);
    expect(
      screen.getByRole("form", { name: "Adjust batch b2b2b2b2" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Reason")).toHaveValue("");
  });
});

describe("the adjustment form", () => {
  it("has Category (none selected), Change, Reason, Review change and Cancel", async () => {
    seedTwo();
    await open();
    await click("Adjust stock for batch a1a1a1a1");
    for (const c of ["Damaged", "Missing", "Found", "Other"])
      expect(screen.getByLabelText(c)).not.toBeChecked();
    expect(
      screen.getByLabelText("Change (for example -2 or +5)"),
    ).toBeVisible();
    expect(screen.getByLabelText("Reason")).toHaveAttribute("maxlength", "500");
    expect(screen.getByRole("button", { name: "Review change" })).toBeVisible();
    await click("Cancel");
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("shows every error at once under its field and sends nothing", async () => {
    seedTwo();
    await open();
    await click("Adjust stock for batch a1a1a1a1");
    await click("Review change");
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts).toEqual([
      "Choose a category",
      "Enter the change, for example -2 or +5",
      "Enter a reason",
    ]);
    expect(backend.restPaths().some((p) => p.endsWith("limit=2"))).toBe(false);
    expect(adjustCalls()).toHaveLength(0);
  });

  it.each([
    ["Damaged", "5", "Damaged or missing stock must be a decrease: enter -5"],
    ["Found", "-1", "Found stock must be an increase: enter +1"],
    ["Other", "0", "The change cannot be 0"],
    ["Other", "x", "The change must be a whole number like -2 or +5"],
    ["Other", "9007199254740992", "The change is too large"],
    ["Damaged", "-5", "Cannot remove 5: only 4 left in this batch"],
  ])("%s with %s says %s", async (category, change, text) => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", category, change, "because");
    await click("Review change");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
  });

  it("says how much more the batch can hold", async () => {
    batch({
      id: A,
      quantity_remaining: 10,
      quantity_purchased: 10,
      status: "active",
      approved_at: "2026-11-01T10:00:00+00:00",
    });
    await open();
    await fillForm("a1a1a1a1", "Found", "+1", "recount");
    await click("Review change");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Cannot add 1: this batch can hold at most 0 more (purchased 10)",
    );
  });

  it("accepts -2, +5, 5 and 007 as numbers", async () => {
    batch({
      id: A,
      quantity_remaining: 4,
      quantity_purchased: 10,
      status: "active",
      approved_at: "2026-11-01T10:00:00+00:00",
    });
    await open();
    await fillForm("a1a1a1a1", "Other", "007", "recount");
    await click("Review change");
    expect(
      screen.getByText(
        "Cannot add 7: this batch can hold at most 6 more (purchased 10)",
      ),
    ).toBeInTheDocument();
    type("Change (for example -2 or +5)", "+5");
    await click("Review change");
    expect(
      screen.getByText("Batch a1a1a1a1: remaining changes from 4 to 9"),
    ).toBeInTheDocument();
  });
});

describe("the preview", () => {
  it("shows the lines, with the status and the active batch after (case: the active batch is used up)", async () => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", "Missing", "-4", "  lost in the move ");
    await click("Review change");
    expect(
      screen.getByText("Batch a1a1a1a1: remaining changes from 4 to 0"),
    ).toBeInTheDocument();
    expect(screen.getByText("Category: Missing")).toBeInTheDocument();
    expect(screen.getByText("Reason: lost in the move")).toBeInTheDocument();
    expect(screen.getByText("Status after: Depleted")).toBeInTheDocument();
    expect(
      screen.getByText("Active batch after: b2b2b2b2"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm adjustment" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("reads the two oldest approved batches with stock for it", async () => {
    seedTwo();
    await open();
    await fillForm("b2b2b2b2", "Other", "-1", "x");
    await click("Review change");
    const read = backend
      .restPaths()
      .find((p) =>
        p.startsWith(
          "inventory_batches?select=id,approved_at,quantity_remaining",
        ),
      )!;
    expect(read).toBe(
      `inventory_batches?select=id,approved_at,quantity_remaining&item_id=eq.${ITEM_ID}&approved_at=not.is.null&quantity_remaining=gt.0&order=approved_at.asc,id.asc&limit=2`,
    );
    expect(screen.getByText("Status after: Queued")).toBeInTheDocument();
    expect(
      screen.getByText("Active batch after: a1a1a1a1"),
    ).toBeInTheDocument();
  });

  it("makes a depleted older batch that gets stock the active one (case: older than the active)", async () => {
    seedTwo();
    batch({
      id: C,
      quantity_remaining: 0,
      quantity_purchased: 8,
      status: "depleted",
      approved_at: "2026-10-01T10:00:00+00:00",
    });
    await open("?status=all");
    await fillForm("c3c3c3c3", "Found", "+3", "recount");
    await click("Review change");
    expect(screen.getByText("Status after: Active")).toBeInTheDocument();
    expect(
      screen.getByText("Active batch after: c3c3c3c3"),
    ).toBeInTheDocument();
  });

  it("makes a depleted newer batch that gets stock Queued, the active batch unchanged", async () => {
    seedTwo();
    batch({
      id: C,
      quantity_remaining: 0,
      quantity_purchased: 8,
      status: "depleted",
      approved_at: "2026-12-01T10:00:00+00:00",
    });
    await open("?status=all");
    await fillForm("c3c3c3c3", "Found", "+3", "recount");
    await click("Review change");
    expect(screen.getByText("Status after: Queued")).toBeInTheDocument();
    expect(
      screen.getByText("Active batch after: a1a1a1a1"),
    ).toBeInTheDocument();
  });

  it("says Could not check the batches and keeps the form when the read fails", async () => {
    seedTwo();
    backend.override = (call) =>
      call.url.endsWith("limit=2") ? { status: 500, body: {} } : undefined;
    await open();
    await fillForm("a1a1a1a1", "Other", "-1", "typed text");
    await click("Review change");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not check the batches. Try again.",
    );
    expect(screen.getByLabelText("Reason")).toHaveValue("typed text");
    expect(screen.queryByText(/Batch a1a1a1a1: remaining/)).toBeNull();
  });

  it("goes back to the fields with a notice when a reload changes the batch", async () => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", "Other", "-1", "typed text");
    await click("Review change");
    expect(
      screen.getByText("Batch a1a1a1a1: remaining changes from 4 to 3"),
    ).toBeInTheDocument();
    backend.tables.inventory_batches[0]!.quantity_remaining = 2;
    await click("Refresh");
    expect(
      screen.getByText("The batch changed. Check the numbers again"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Reason")).toHaveValue("typed text");
    expect(
      screen.queryByRole("button", { name: "Confirm adjustment" }),
    ).toBeNull();
  });

  it("Edit goes back to the fields with the text kept", async () => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", "Other", "-1", "typed text");
    await click("Review change");
    await click("Edit");
    expect(screen.getByLabelText("Reason")).toHaveValue("typed text");
    expect(screen.getByLabelText("Other")).toBeChecked();
  });
});

describe("confirming an adjustment", () => {
  const reviewed = async () => {
    seedTwo();
    await open();
    await fillForm("a1a1a1a1", "Damaged", "-2", " dropped ");
    await click("Review change");
  };

  it("sends one adjust_stock with the body of #39, closes the form and reloads the table and history", async () => {
    await reviewed();
    await click("Confirm adjustment");
    expect(adjustCalls()).toEqual([
      {
        batch_id: A,
        quantity_change: -2,
        category: "damaged",
        reason: "dropped",
        adjustment_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ]);
    expect(live()).toHaveTextContent("Adjusted batch a1a1a1a1: -2");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByText("-2 Damaged")).toBeInTheDocument();
    const row = screen.getByText("a1a1a1a1").closest("tr")!;
    expect(within(row).getAllByRole("cell")[6]).toHaveTextContent("2");
  });

  it("keeps the sort, filter and page when it reloads", async () => {
    seedTwo();
    await open("?sort=remaining&dir=desc");
    await fillForm("a1a1a1a1", "Damaged", "-2", "x");
    await click("Review change");
    await click("Confirm adjustment");
    expect(lastRead()).toContain(
      "order=quantity_remaining.desc.nullslast,id.asc",
    );
    expect(window.location.search).toBe("?sort=remaining&dir=desc");
  });

  it("sends one request for a double click and reads Adjusting...", async () => {
    await reviewed();
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.url.includes("/rpc/adjust_stock"))
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    const confirm = screen.getByRole("button", { name: "Confirm adjustment" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await settle();
    expect(screen.getByRole("button", { name: "Adjusting..." })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Adjust stock for batch b2b2b2b2" }),
    ).toBeDisabled();
    release();
    await settle();
    expect(adjustCalls()).toHaveLength(1);
  });

  it("sends the same adjustment_id after no answer, so the stock changes once", async () => {
    await reviewed();
    let first = true;
    backend.override = (call) => {
      if (first && call.url.includes("/rpc/adjust_stock")) {
        first = false;
        return "hang";
      }
      return undefined;
    };
    fireEvent.click(screen.getByRole("button", { name: "Confirm adjustment" }));
    await advance(10_000);
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "No answer from the server. Try again.",
      "If you are not sure it went through, press Cancel and check the history under the batch.",
    ]);
    // The preview stays, and Edit is gone: the call may have worked
    expect(
      screen.getByText("Batch a1a1a1a1: remaining changes from 4 to 2"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    await click("Confirm adjustment");
    const bodies = adjustCalls();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.adjustment_id).toBe(bodies[1]!.adjustment_id);
    expect(backend.tables.inventory_batches[0]!.quantity_remaining).toBe(2);
    expect(live()).toHaveTextContent("Adjusted batch a1a1a1a1: -2");
  });

  it("uses a new adjustment_id when the form is opened again", async () => {
    await reviewed();
    await click("Confirm adjustment");
    await fillForm("a1a1a1a1", "Damaged", "-1", "again");
    await click("Review change");
    await click("Confirm adjustment");
    const ids = adjustCalls().map((b) => b.adjustment_id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("P0002 closes the form, says Batch not found and reloads", async () => {
    await reviewed();
    backend.override = (call) =>
      call.url.includes("/rpc/adjust_stock")
        ? { status: 404, body: { code: "P0002" } }
        : undefined;
    const reads = backend.restPaths().length;
    await click("Confirm adjustment");
    expect(screen.getByRole("alert")).toHaveTextContent("Batch not found");
    expect(screen.queryByRole("form")).toBeNull();
    expect(backend.restPaths().length).toBeGreaterThan(reads + 1);
  });

  it("55000 closes the form with This batch cannot be adjusted yet", async () => {
    await reviewed();
    backend.override = (call) =>
      call.url.includes("/rpc/adjust_stock")
        ? { status: 500, body: { code: "55000" } }
        : undefined;
    await click("Confirm adjustment");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This batch cannot be adjusted yet",
    );
  });

  it("23514 goes back to the fields and reloads", async () => {
    await reviewed();
    backend.override = (call) =>
      call.url.includes("/rpc/adjust_stock")
        ? { status: 400, body: { code: "23514" } }
        : undefined;
    await click("Confirm adjustment");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The batch changed and this change no longer fits. Check the numbers and try again",
    );
    expect(screen.getByLabelText("Reason")).toHaveValue(" dropped ");
  });

  it.each([
    [403, "42501", "You are not allowed to do this"],
    [
      400,
      "22023",
      "The adjustment was rejected. Check the change, category and reason and try again",
    ],
    [500, "XX000", "Something went wrong. Try again."],
  ])("maps %s %s", async (status, code, text) => {
    await reviewed();
    backend.override = (call) =>
      call.url.includes("/rpc/adjust_stock")
        ? { status, body: { code } }
        : undefined;
    await click("Confirm adjustment");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(
      screen.getByRole("button", { name: "Confirm adjustment" }),
    ).toBeVisible();
  });

  it("shows the session notice and keeps the form on a 401", async () => {
    await reviewed();
    backend.override = (call) =>
      call.url.includes("/rpc/adjust_stock")
        ? { status: 401, body: {} }
        : undefined;
    await click("Confirm adjustment");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm adjustment" }),
    ).toBeVisible();
  });
});
