import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeFlash } from "../../lib/items/flash";
import { encodeSearch } from "../../lib/items/paths";
import {
  batchRow,
  installBackend,
  itemRow,
  newId,
  type Backend,
} from "../../lib/test/backend";
import { resetStore, store } from "../../lib/test/next-mocks";
import { advance, captureConsole, FAKE, settle } from "../../lib/test/ui";
import { EditItem } from "./[id]/edit-item";
import { ItemEditor } from "./item-editor";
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

beforeEach(() => {
  resetStore();
  takeFlash();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  window.history.replaceState(null, "", "/items");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

const ITEM_ID = "11111111-1111-4111-8111-111111111111";

const seedItem = (over = {}) => {
  const row = itemRow({
    id: ITEM_ID,
    name: "Rice",
    unit: "50kg bag",
    barcode: "5449000000996",
    reorder_threshold: 5,
    target_stock: 10,
    ...over,
  });
  backend.tables.items.push(row);
  return row;
};

const lastRead = (prefix = "items?") =>
  backend
    .restPaths()
    .filter((p) => p.startsWith(prefix))
    .at(-1)!;

const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const live = () => document.querySelector('[aria-live="polite"]')!;
const itemWrites = () => backend.writes.filter((w) => w.table === "items");

async function openList() {
  render(<ItemsView />);
  await settle();
}

describe("the item list", () => {
  it("shows one table with the columns, links and plain numbers", async () => {
    seedItem({ reorder_threshold: 1200, target_stock: 2000 });
    backend.tables.items.push(
      itemRow({
        name: "Salt",
        unit: "1kg",
        barcode: null,
        active: false,
        created_by: "x",
        creator: { role: "buyer" },
      }),
      itemRow({ name: "Oil", created_by: "x", creator: { role: "cashier" } }),
    );
    await openList();
    expect(
      screen.getByRole("heading", { level: 1, name: "Items" }),
    ).toBeVisible();
    const region = screen.getByRole("region", { name: "Items" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent!.replace(/ \(.*\)$/, "")),
    ).toEqual([
      "Name",
      "Unit",
      "Barcode",
      "Reorder at",
      "Target",
      "Status",
      "Created by",
      "Actions",
    ]);
    const rows = within(region).getAllByRole("row").slice(1);
    const cells = rows.map((r) =>
      within(r)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    );
    expect(cells).toEqual([
      [
        "Oil",
        "50kg bag",
        "none",
        "5",
        "10",
        "Active",
        "Cashier",
        "EditBatches",
      ],
      [
        "Rice",
        "50kg bag",
        "5449000000996",
        "1200",
        "2000",
        "Active",
        "Not recorded",
        "EditBatches",
      ],
      ["Salt", "1kg", "none", "5", "10", "Inactive", "Buyer", "EditBatches"],
    ]);
    const riceRow = rows[1]!;
    expect(within(riceRow).getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      `/items/${ITEM_ID}`,
    );
    expect(
      within(riceRow).getByRole("link", { name: "Batches" }),
    ).toHaveAttribute("href", `/items/${ITEM_ID}/batches`);
    expect(screen.getByRole("link", { name: "New item" })).toHaveAttribute(
      "href",
      "/items/new",
    );
    expect(screen.getByText("3 rows")).toBeInTheDocument();
    expect(screen.getByText("Updated 14:05:09")).toBeInTheDocument();
  });

  it("sends the request of #38 with the embedded creator, 25 rows and the default order", async () => {
    seedItem();
    await openList();
    const path = lastRead();
    expect(path).toContain(
      "select=id,name,barcode,unit,reorder_threshold,target_stock,active,created_by,creator:profiles!created_by(role)",
    );
    expect(path).toContain("order=name.asc.nullslast,id.asc&limit=25&offset=0");
    expect(path).not.toContain("inner");
  });

  it("says No items yet, and No items match under a filter, with no pager", async () => {
    await openList();
    expect(screen.getByText("No items yet")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "inactive" },
    });
    await settle();
    expect(screen.getByText("No items match")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("applies the search 300 ms after the last keystroke, trimmed", async () => {
    seedItem();
    await openList();
    const before = backend.restPaths().length;
    type("Name or barcode", "  ric");
    await advance(299);
    expect(backend.restPaths()).toHaveLength(before);
    type("Name or barcode", "  rice ");
    await advance(299);
    expect(backend.restPaths()).toHaveLength(before);
    await advance(1);
    expect(backend.restPaths()).toHaveLength(before + 1);
    expect(lastRead()).toContain(`&or=${encodeSearch("rice")}`);
    expect(window.location.search).toContain("q=rice");
  });

  it("applies the search at once on Enter and when cleared", async () => {
    seedItem();
    await openList();
    type("Name or barcode", "rice");
    fireEvent.keyDown(screen.getByLabelText("Name or barcode"), {
      key: "Enter",
    });
    await settle();
    expect(lastRead()).toContain("&or=");
    type("Name or barcode", "");
    await settle();
    expect(lastRead()).not.toContain("&or=");
  });

  it("keeps 100 characters of the search", async () => {
    await openList();
    type("Name or barcode", "x".repeat(150));
    expect(screen.getByLabelText("Name or barcode")).toHaveValue(
      "x".repeat(100),
    );
    fireEvent.keyDown(screen.getByLabelText("Name or barcode"), {
      key: "Enter",
    });
    await settle();
    expect(window.location.search).toContain(`q=${"x".repeat(100)}`);
  });

  it.each(["50%", "a_b", "a,b", "(x)", '"q"', "\\"])(
    "sends the search %j escaped as #38 does",
    async (text) => {
      await openList();
      type("Name or barcode", text);
      fireEvent.keyDown(screen.getByLabelText("Name or barcode"), {
        key: "Enter",
      });
      await settle();
      expect(lastRead()).toContain(`&or=${encodeSearch(text)}`);
    },
  );

  it("filters by status and by buyers (the inner join), and Clear filters undoes them", async () => {
    await openList();
    const clear = screen.getByRole("button", { name: "Clear filters" });
    expect(clear).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "active" },
    });
    await settle();
    expect(lastRead()).toContain("&active=eq.true");
    expect(screen.getByLabelText("Status")).toHaveValue("active");
    fireEvent.click(screen.getByLabelText("Created by buyers"));
    await settle();
    expect(lastRead()).toContain("creator:profiles!created_by!inner(role)");
    expect(lastRead()).toContain("&creator.role=eq.buyer");
    expect(screen.getByLabelText("Created by buyers")).toBeChecked();
    type("Name or barcode", "x");
    fireEvent.keyDown(screen.getByLabelText("Name or barcode"), {
      key: "Enter",
    });
    await settle();
    expect(clear).toBeEnabled();
    await click("Clear filters");
    expect(screen.getByLabelText("Status")).toHaveValue("");
    expect(screen.getByLabelText("Created by buyers")).not.toBeChecked();
    expect(screen.getByLabelText("Name or barcode")).toHaveValue("");
    expect(lastRead()).not.toContain("active=eq");
    expect(window.location.search).toBe("");
  });

  it("shows inactive items in the default list", async () => {
    seedItem({ active: false });
    await openList();
    expect(
      within(screen.getByRole("region", { name: "Items" })).getByText(
        "Inactive",
      ),
    ).toBeInTheDocument();
  });

  it("says Loading... while it loads, and Could not load items with Try again after a failure", async () => {
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/items?")
        ? { status: 500, body: { code: "XX000" } }
        : undefined;
    render(<ItemsView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load items");
    fail = false;
    seedItem();
    await click("Try again");
    expect(screen.getByText("Rice")).toBeInTheDocument();
    expect(screen.queryByText("Could not load items")).toBeNull();
  });

  it("keeps the rows after a failed reload and says when they are from", async () => {
    seedItem();
    await openList();
    backend.override = (call) =>
      call.url.includes("/rest/v1/items?")
        ? { status: 500, body: { code: "XX000" } }
        : undefined;
    vi.setSystemTime(new Date("2026-11-22T14:09:00"));
    await click("Refresh");
    expect(screen.getByText("Rice")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh. Showing the rows from 14:05:09.",
    );
  });

  it("never lets an answer for an older filter replace the current rows", async () => {
    seedItem({ name: "Aaa", active: true });
    seedItem({ id: newId(), name: "Zzz", active: false });
    const release: Array<() => void> = [];
    let seen = 0;
    backend.override = async (call) => {
      if (call.url.includes("/rest/v1/items?") && ++seen === 2)
        await new Promise<void>((resolve) => release.push(resolve));
      return undefined;
    };
    await openList();
    // Inactive (held), then Active (answered at once)
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "inactive" },
    });
    await settle();
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "active" },
    });
    await settle();
    expect(screen.getByText("Aaa")).toBeInTheDocument();
    release.forEach((r) => r());
    await settle();
    expect(screen.getByText("Aaa")).toBeInTheDocument();
    expect(screen.queryByText("Zzz")).toBeNull();
  });

  it("shows the session notice and keeps the rows and the typed text on a 401", async () => {
    seedItem();
    await openList();
    type("Name or barcode", "ri");
    backend.override = (call) =>
      call.url.includes("/rest/v1/items?")
        ? { status: 401, body: { code: "PGRST301" } }
        : undefined;
    await click("Refresh");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(screen.getByText("Rice")).toBeInTheDocument();
    expect(screen.getByLabelText("Name or barcode")).toHaveValue("ri");
  });

  it("clears the rows on a 403", async () => {
    seedItem();
    await openList();
    backend.override = (call) =>
      call.url.includes("/rest/v1/items?")
        ? { status: 403, body: { code: "42501" } }
        : undefined;
    await click("Refresh");
    expect(screen.queryByText("Rice")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You are not allowed to do this",
    );
  });

  it("shows the message handed over by the form that came before", async () => {
    const { setFlash } = await import("../../lib/items/flash");
    setFlash("Created Rice");
    await openList();
    expect(live()).toHaveTextContent("Created Rice");
  });
});

// ---- create ---------------------------------------------------------------

const fill = (over: Partial<Record<string, string>> = {}) => {
  const v = {
    Name: "Rice",
    Unit: "50kg bag",
    "Barcode (optional)": "",
    "Reorder threshold": "0",
    "Target stock": "0",
    ...over,
  };
  for (const [label, value] of Object.entries(v)) type(label, value);
};

describe("create an item", () => {
  it("has the fields, the defaults 0 and the buttons", () => {
    render(<ItemEditor />);
    expect(
      screen.getByRole("heading", { level: 1, name: "New item" }),
    ).toBeVisible();
    for (const label of [
      "Name",
      "Unit",
      "Barcode (optional)",
      "Reorder threshold",
      "Target stock",
    ])
      expect(screen.getByLabelText(label)).toBeVisible();
    expect(screen.getByLabelText("Reorder threshold")).toHaveValue("0");
    expect(screen.getByLabelText("Target stock")).toHaveValue("0");
    expect(screen.getByRole("button", { name: "Save item" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("shows every validation error at once, under its field, and sends nothing", async () => {
    render(<ItemEditor />);
    fill({
      Name: "  ",
      Unit: "u".repeat(31),
      "Barcode (optional)": "a b",
      "Reorder threshold": "-1",
      "Target stock": "x",
    });
    await click("Save item");
    const err = (label: string) =>
      document.getElementById(
        screen.getByLabelText(label).getAttribute("aria-describedby")!,
      )!.textContent;
    expect(err("Name")).toBe("Enter the item name");
    expect(err("Unit")).toBe("Unit must be 30 characters or fewer");
    expect(err("Barcode (optional)")).toBe("Barcode must not contain spaces");
    expect(err("Reorder threshold")).toBe(
      "Reorder threshold must be a whole number of 0 or more",
    );
    expect(err("Target stock")).toBe(
      "Target stock must be a whole number of 0 or more",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(5);
    expect(itemWrites()).toHaveLength(0);
  });

  it("checks the target against the threshold and the largest number as BigInt", async () => {
    render(<ItemEditor />);
    fill({
      "Reorder threshold": "9007199254740991",
      "Target stock": "9007199254740992",
    });
    await click("Save item");
    expect(screen.getByText("Target stock is too large")).toBeInTheDocument();
    fill({ "Reorder threshold": "10", "Target stock": "9" });
    await click("Save item");
    expect(
      screen.getByText("Target stock must be at least the reorder threshold"),
    ).toBeInTheDocument();
    fill({
      "Reorder threshold": "9007199254740991",
      "Target stock": "9007199254740991",
    });
    await click("Save item");
    expect(itemWrites()).toHaveLength(1);
    expect(itemWrites()[0]!.body.reorder_threshold).toBe(9007199254740991);
  });

  it("sends one POST with the body of #38 C, trimmed, 007 as 7, no created_by, and goes to the list", async () => {
    render(<ItemEditor />);
    fill({
      Name: "  Rice ",
      Unit: " 50kg bag ",
      "Reorder threshold": "007",
      "Target stock": "12",
    });
    await click("Save item");
    expect(itemWrites()).toHaveLength(1);
    const body = itemWrites()[0]!.body;
    expect(body).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "Rice",
      unit: "50kg bag",
      reorder_threshold: 7,
      target_stock: 12,
      active: true,
    });
    expect(body).not.toHaveProperty("barcode");
    expect(body).not.toHaveProperty("created_by");
    expect(store.navigations).toEqual(["/items"]);
    cleanup();
    await openList();
    expect(live()).toHaveTextContent("Created Rice");
  });

  it("sends the barcode when there is one", async () => {
    render(<ItemEditor />);
    fill({ "Barcode (optional)": " 036000291452 " });
    await click("Save item");
    expect(itemWrites()[0]!.body.barcode).toBe("036000291452");
  });

  it("sends one request for a double click and reads Saving... meanwhile", async () => {
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.method === "POST" && call.url.includes("/rest/v1/items"))
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    render(<ItemEditor />);
    fill();
    const save = screen.getByRole("button", { name: "Save item" });
    fireEvent.click(save);
    fireEvent.click(save);
    await settle();
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    release();
    await settle();
    expect(itemWrites()).toHaveLength(1);
  });

  it("keeps the same id for a retry after no answer, and the typed text", async () => {
    let first = true;
    backend.override = (call) => {
      if (
        first &&
        call.method === "POST" &&
        call.url.includes("/rest/v1/items")
      ) {
        first = false;
        return "network";
      }
      return undefined;
    };
    render(<ItemEditor />);
    fill({ Name: "Salt" });
    await click("Save item");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No answer from the server. Try again.",
    );
    expect(screen.getByLabelText("Name")).toHaveValue("Salt");
    await click("Save item");
    const ids = backend.fake
      .callsTo("rest")
      .filter((c) => c.method === "POST" && c.url.includes("/rest/v1/items"))
      .map((c) => (c.body as Record<string, unknown>).id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(store.navigations).toEqual(["/items"]);
  });

  it("names the item that has the barcode (a 23505), inactive ones included", async () => {
    backend.tables.items.push(
      itemRow({ name: "Old rice", barcode: "ABC-1", active: false }),
    );
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 409, body: { code: "23505" } }
        : undefined;
    render(<ItemEditor />);
    fill({ "Barcode (optional)": "ABC-1" });
    await click("Save item");
    expect(
      screen.getByText("Barcode already used by Old rice"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Rice");
    expect(store.navigations).toEqual([]);
  });

  it("says another item when the lookup finds nothing or fails", async () => {
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 409, body: { code: "23505" } }
        : undefined;
    render(<ItemEditor />);
    fill({ "Barcode (optional)": "ZZZ" });
    await click("Save item");
    expect(
      screen.getByText("Barcode already used by another item"),
    ).toBeInTheDocument();
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 409, body: { code: "23505" } }
        : call.url.includes("barcode=eq.")
          ? "network"
          : undefined;
    await click("Save item");
    expect(
      screen.getByText("Barcode already used by another item"),
    ).toBeInTheDocument();
  });

  it("counts a lookup that finds this form's own id as a success", async () => {
    let landed = false;
    backend.override = (call) => {
      if (
        call.method === "POST" &&
        call.url.includes("/rest/v1/items") &&
        !landed
      ) {
        landed = true;
        // The first answer was lost, but the row was written
        const body = call.body as Record<string, unknown>;
        backend.tables.items.push(
          itemRow({ ...body, creator: { role: "admin" } }),
        );
        return { status: 409, body: { code: "23505" } };
      }
      return undefined;
    };
    render(<ItemEditor />);
    fill({ "Barcode (optional)": "ABC-9" });
    await click("Save item");
    expect(store.navigations).toEqual(["/items"]);
    expect(takeFlash()).toBe("Created Rice");
  });

  it("treats ABC-1 and abc-1, and 036000291452 and 0036000291452, as different barcodes", async () => {
    backend.tables.items.push(
      itemRow({ name: "Lower", barcode: "abc-1" }),
      itemRow({ name: "Short", barcode: "036000291452" }),
    );
    render(<ItemEditor />);
    fill({ "Barcode (optional)": "ABC-1" });
    await click("Save item");
    expect(store.navigations).toEqual(["/items"]);
    cleanup();
    store.navigations.length = 0;
    takeFlash();
    render(<ItemEditor />);
    fill({ "Barcode (optional)": "0036000291452" });
    await click("Save item");
    expect(store.navigations).toEqual(["/items"]);
    expect(backend.tables.items.map((i) => i.barcode).sort()).toEqual([
      "0036000291452",
      "036000291452",
      "ABC-1",
      "abc-1",
    ]);
  });

  it.each([
    ["23514", "The values were rejected. Check them and try again"],
    ["42501", "You are not allowed to do this"],
    ["XX000", "Something went wrong. Try again."],
  ])("maps the database code %s", async (code, text) => {
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 400, body: { code } }
        : undefined;
    render(<ItemEditor />);
    fill();
    await click("Save item");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.getByLabelText("Name")).toHaveValue("Rice");
  });

  it("maps a 403 and an ended session, and keeps the typed text", async () => {
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 403, body: {} }
        : undefined;
    render(<ItemEditor />);
    fill();
    await click("Save item");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You are not allowed to do this",
    );
    backend.override = (call) =>
      call.method === "POST" && call.url.includes("/rest/v1/items")
        ? { status: 401, body: {} }
        : undefined;
    await click("Save item");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Rice");
  });

  it("Cancel goes back to the list without a request", async () => {
    render(<ItemEditor />);
    await click("Cancel");
    expect(store.navigations).toEqual(["/items"]);
    expect(itemWrites()).toHaveLength(0);
  });
});

// ---- edit -----------------------------------------------------------------

async function openEdit(id = ITEM_ID) {
  render(<EditItem id={id} />);
  await settle();
}

describe("edit an item", () => {
  it("says Loading..., then shows the form filled in", async () => {
    seedItem();
    render(<EditItem id={ITEM_ID} />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    await settle();
    expect(screen.getByLabelText("Name")).toHaveValue("Rice");
    expect(screen.getByLabelText("Unit")).toHaveValue("50kg bag");
    expect(screen.getByLabelText("Barcode (optional)")).toHaveValue(
      "5449000000996",
    );
    expect(screen.getByLabelText("Reorder threshold")).toHaveValue("5");
    expect(screen.getByLabelText("Target stock")).toHaveValue("10");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible();
  });

  it("says Item not found for an unknown id, and for a non-UUID with no request", async () => {
    await openEdit(newId());
    expect(screen.getByText("Item not found")).toBeInTheDocument();
    cleanup();
    const before = backend.apiCalls.length;
    await openEdit("not-a-uuid");
    expect(screen.getByText("Item not found")).toBeInTheDocument();
    expect(backend.apiCalls).toHaveLength(before);
  });

  it("says Could not load the item with Try again", async () => {
    seedItem();
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/items?")
        ? { status: 500, body: {} }
        : undefined;
    await openEdit();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the item",
    );
    fail = false;
    await click("Try again");
    expect(screen.getByLabelText("Name")).toHaveValue("Rice");
  });

  it("sends nothing and says No changes to save when nothing changed", async () => {
    seedItem();
    await openEdit();
    await click("Save changes");
    expect(live()).toHaveTextContent("No changes to save");
    expect(itemWrites()).toHaveLength(0);
  });

  it("sends a PATCH with only the changed fields, and goes to the list with Saved", async () => {
    seedItem();
    await openEdit();
    type("Name", " Brown rice ");
    type("Target stock", "20");
    await click("Save changes");
    expect(itemWrites()).toEqual([
      {
        method: "PATCH",
        table: "items",
        body: { name: "Brown rice", target_stock: 20 },
      },
    ]);
    expect(store.navigations).toEqual(["/items"]);
    expect(takeFlash()).toBe("Saved Brown rice");
    expect(backend.tables.items[0]!.name).toBe("Brown rice");
  });

  it("sends a null barcode when it is cleared", async () => {
    seedItem();
    await openEdit();
    type("Barcode (optional)", "");
    await click("Save changes");
    expect(itemWrites()[0]!.body).toEqual({ barcode: null });
  });

  it("does not let a legacy name over 100 characters block an edit of another field", async () => {
    seedItem({ name: "N".repeat(120) });
    await openEdit();
    type("Unit", "25kg bag");
    await click("Save changes");
    expect(itemWrites()[0]!.body).toEqual({ unit: "25kg bag" });
  });

  it("names the other item on a duplicate barcode", async () => {
    seedItem();
    backend.tables.items.push(itemRow({ name: "Salt", barcode: "SALT-1" }));
    await openEdit();
    type("Barcode (optional)", "SALT-1");
    await click("Save changes");
    expect(
      screen.getByText("Barcode already used by Salt"),
    ).toBeInTheDocument();
  });

  it("says Item not found when the item is gone at save time", async () => {
    seedItem();
    await openEdit();
    backend.tables.items.length = 0;
    type("Name", "Other");
    await click("Save changes");
    expect(screen.getByText("Item not found")).toBeInTheDocument();
  });

  it("links to the batches of the item", async () => {
    seedItem();
    await openEdit();
    expect(
      screen.getByRole("link", { name: "Stock and batches" }),
    ).toHaveAttribute("href", `/items/${ITEM_ID}/batches`);
  });
});

// ---- deactivate and reactivate ---------------------------------------------

describe("deactivate and reactivate", () => {
  const stockRow = (remaining: number) =>
    batchRow({
      item_id: ITEM_ID,
      quantity_remaining: remaining,
      quantity_purchased: 50,
    });

  it("deactivates at once when there is no stock, after checking it", async () => {
    seedItem();
    await openEdit();
    await click("Deactivate");
    expect(
      backend
        .restPaths()
        .some((p) =>
          p.startsWith("inventory_batches?select=quantity_remaining"),
        ),
    ).toBe(true);
    expect(live()).toHaveTextContent("Deactivated Rice");
    expect(itemWrites()).toEqual([
      { method: "PATCH", table: "items", body: { active: false } },
    ]);
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeVisible();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
  });

  it("reads Checking stock... while it checks", async () => {
    seedItem();
    await openEdit();
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.url.includes("inventory_batches"))
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    const button = screen.getByRole("button", { name: "Deactivate" });
    fireEvent.click(button);
    fireEvent.click(button);
    await settle();
    expect(
      screen.getByRole("button", { name: "Checking stock..." }),
    ).toBeDisabled();
    release();
    await settle();
    expect(itemWrites()).toHaveLength(1);
  });

  it("asks first when there is stock, in the page, and Cancel sends nothing", async () => {
    seedItem();
    backend.tables.inventory_batches.push(stockRow(7), stockRow(5));
    await openEdit();
    await click("Deactivate");
    expect(
      screen.getByText(
        "Rice still has 12 in stock. Cashiers will no longer see it and buyers cannot order it. Deactivate anyway?",
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Confirm" })).getByRole(
        "button",
        {
          name: "Cancel",
        },
      ),
    );
    await settle();
    expect(itemWrites()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeVisible();
    await click("Deactivate");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Confirm" })).getByRole(
        "button",
        {
          name: "Deactivate",
        },
      ),
    );
    await settle();
    expect(itemWrites()).toHaveLength(1);
    expect(live()).toHaveTextContent("Deactivated Rice");
  });

  it("sends one request for a double click on the confirmation", async () => {
    seedItem();
    backend.tables.inventory_batches.push(stockRow(3));
    await openEdit();
    await click("Deactivate");
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.method === "PATCH")
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    const confirm = within(
      screen.getByRole("group", { name: "Confirm" }),
    ).getByRole("button", {
      name: "Deactivate",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await settle();
    expect(
      screen.getByRole("button", { name: "Deactivating..." }),
    ).toBeDisabled();
    release();
    await settle();
    expect(itemWrites()).toHaveLength(1);
  });

  it("deactivates nothing when the stock cannot be read", async () => {
    seedItem();
    backend.override = (call) =>
      call.url.includes("inventory_batches")
        ? { status: 500, body: {} }
        : undefined;
    await openEdit();
    await click("Deactivate");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not check the stock. Nothing was changed. Try again.",
    );
    expect(itemWrites()).toHaveLength(0);
  });

  it("reactivates with no check and no confirmation", async () => {
    seedItem({ active: false });
    await openEdit();
    await click("Reactivate");
    expect(live()).toHaveTextContent("Reactivated Rice");
    expect(
      backend.restPaths().some((p) => p.startsWith("inventory_batches")),
    ).toBe(false);
    expect(itemWrites()).toEqual([
      { method: "PATCH", table: "items", body: { active: true } },
    ]);
  });

  it("never sends the unsaved form text, and has no delete button", async () => {
    seedItem();
    await openEdit();
    type("Name", "Changed but not saved");
    await click("Deactivate");
    expect(itemWrites()[0]!.body).toEqual({ active: false });
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("maps a failed deactivation", async () => {
    seedItem();
    backend.override = (call) =>
      call.method === "PATCH" ? { status: 403, body: {} } : undefined;
    await openEdit();
    await click("Deactivate");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You are not allowed to do this",
    );
  });
});

it("prints nothing secret to the console through a full create flow", async () => {
  const out = await captureConsole(async () => {
    render(<ItemEditor />);
    fill();
    await click("Save item");
  });
  expect(out).toBe("");
});
