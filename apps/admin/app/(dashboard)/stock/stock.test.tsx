import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureDownloads, type Downloads } from "../../lib/test/download";
import {
  ADMIN_TOKEN,
  installBackend,
  lowRow,
  newId,
  shoppingRow,
  type Backend,
} from "../../lib/test/backend";
import { resetStore } from "../../lib/test/next-mocks";
import { parseCsv } from "../../lib/test/csv-parse";
import { advance, captureConsole, FAKE, settle } from "../../lib/test/ui";
import { ShoppingView } from "./shopping-list/shopping-view";
import { StockView } from "./stock-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const NOW = new Date("2026-11-22T10:00:00Z");

let backend: Backend;
let downloads: Downloads;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  downloads = captureDownloads();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  downloads.restore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function open(view: "low" | "shopping") {
  const result = render(view === "low" ? <StockView /> : <ShoppingView />);
  await settle();
  return result;
}

const click = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};

const lastFile = async () => {
  const f = downloads.files.at(-1);
  if (!f) throw new Error("no download");
  return { name: f.filename, text: await f.text(), blob: f.blob };
};

const named = (name: string, over: Parameters<typeof lowRow>[0] = {}) =>
  lowRow({ name, id: newId(), ...over });

describe("Low stock page", () => {
  it("has the heading, the table columns and one row per row of the view", async () => {
    backend.lowStock = [
      named("Rice", { total_stock: 3, reorder_threshold: 5 }),
    ];
    await open("low");
    expect(
      screen.getByRole("heading", { level: 1, name: "Low stock" }),
    ).toBeInTheDocument();
    const headers = screen
      .getAllByRole("columnheader")
      .map((h) => [h.textContent, h.getAttribute("scope")]);
    expect(headers).toEqual([
      ["Item", "col"],
      ["Unit", "col"],
      ["Stock", "col"],
      ["Reorder at", "col"],
    ]);
    const row = screen.getAllByRole("row")[1] as HTMLElement;
    expect(
      within(row)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Rice", "50kg bag", "3", "5"]);
  });

  it("asks the view in name order and does not filter again", async () => {
    backend.lowStock = [named("Sugar"), named("Rice")];
    await open("low");
    expect(backend.restPaths()).toEqual([
      "admin_low_stock?select=id,name,unit,total_stock,reorder_threshold&order=name.asc,id.asc&limit=1000&offset=0",
    ]);
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]?.textContent);
    expect(names).toEqual(["Rice", "Sugar"]);
    // Whatever the view sends is shown, even stock at the threshold: the view decides
    backend.lowStock = [named("Tin", { total_stock: 5, reorder_threshold: 5 })];
    await click("Refresh");
    expect(screen.getByText("Tin")).toBeInTheDocument();
  });

  it("says Out of stock for 0 and never for more than 0", async () => {
    backend.lowStock = [
      named("Rice", { total_stock: 0, reorder_threshold: 5 }),
      named("Sugar", { total_stock: 1, reorder_threshold: 5 }),
    ];
    await open("low");
    const cells = (name: string) =>
      within(screen.getByText(name).closest("tr") as HTMLElement)
        .getAllByRole("cell")
        .map((c) => c.textContent);
    expect(cells("Rice")[2]).toBe("Out of stock");
    expect(cells("Sugar")[2]).toBe("1");
    expect(screen.getAllByText("Out of stock")).toHaveLength(1);
  });

  it("shows no cost, price, margin or GHS", async () => {
    backend.lowStock = [named("Rice")];
    const { container } = await open("low");
    expect(container.textContent).not.toMatch(/GHS|cost|price|margin/i);
  });

  it("has a count line and an Updated time", async () => {
    backend.lowStock = [named("A"), named("B"), named("C")];
    await open("low");
    expect(screen.getByText("3 items")).toBeInTheDocument();
    expect(screen.getByText(/^Updated \d\d:\d\d:\d\d$/)).toBeInTheDocument();
    backend.lowStock = [named("A")];
    await click("Refresh");
    expect(screen.getByText("1 item")).toBeInTheDocument();
    backend.lowStock = [];
    await click("Refresh");
    expect(screen.getByText("no items")).toBeInTheDocument();
  });

  it("an empty list says so and its CSV is the header row only", async () => {
    await open("low");
    expect(screen.getByText("No items are running low")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Download CSV" });
    expect(button).toBeEnabled();
    await click("Download CSV");
    const file = await lastFile();
    expect(file.text).toBe("name,unit,stock,reorder_threshold\r\n");
  });

  it("downloads the table as shown, from a Blob, with no request", async () => {
    backend.lowStock = [
      named("Sugar", { total_stock: 0, reorder_threshold: 4 }),
      named('Rice, "Premium" 50kg', { total_stock: 3, reorder_threshold: 5 }),
      named("=SUM(A1)", { unit: "bag" }),
    ];
    await open("low");
    const before = backend.fake.calls.length;
    const apiBefore = backend.apiCalls.length;
    await click("Download CSV");
    const file = await lastFile();
    expect(file.name).toBe("low-stock-2026-11-22.csv");
    expect(file.text.startsWith("\uFEFF")).toBe(false);
    expect(parseCsv(file.text)).toEqual([
      ["name", "unit", "stock", "reorder_threshold"],
      ["'=SUM(A1)", "bag", "3", "5"],
      ['Rice, "Premium" 50kg', "50kg bag", "3", "5"],
      ["Sugar", "50kg bag", "0", "4"],
    ]);
    expect(file.text).not.toMatch(/GHS|cost|price/i);
    expect(file.blob.type).toContain("text/csv");
    expect(downloads.revoked).toHaveLength(1);
    expect(backend.fake.calls.length).toBe(before);
    expect(backend.apiCalls.length).toBe(apiBefore);
  });

  it("the CSV file is dated with the UTC date, not the local one", async () => {
    // 23:30 UTC on 21 November is already 22 November in Auckland (the test zone)
    vi.setSystemTime(new Date("2026-11-21T23:30:00Z"));
    await open("low");
    await click("Download CSV");
    expect((await lastFile()).name).toBe("low-stock-2026-11-21.csv");
  });

  it("has the two links, the current one marked, and prints", async () => {
    await open("low");
    const nav = screen.getByRole("navigation", { name: "Stock pages" });
    expect(nav).toHaveClass("no-print");
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Low stock", "/stock"],
      ["Shopping list", "/stock/shopping-list"],
    ]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
    expect(links[1]).not.toHaveAttribute("aria-current");
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await click("Print");
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("has a print header with the UTC date and hides the on-screen controls in print", async () => {
    backend.lowStock = [named("Rice")];
    const { container } = await open("low");
    const header = container.querySelector(".print-only") as HTMLElement;
    expect(header.textContent).toBe("Low stock" + "As of 2026-11-22");
    expect(screen.getByRole("heading", { level: 1 })).toHaveClass("no-print");
    for (const name of ["Refresh", "Download CSV", "Print"]) {
      // Buttons are hidden by the `button` rule of the print CSS (see print.test.ts)
      expect(
        screen.getByRole("button", { name }).closest(".no-print"),
      ).not.toBeNull();
    }
  });

  it("shows 1001 rows from two requests", async () => {
    backend.lowStock = Array.from({ length: 1001 }, (_, i) =>
      named(`Item ${String(i).padStart(4, "0")}`),
    );
    await open("low");
    expect(screen.getByText("1001 items")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(1002);
    expect(backend.restPaths()).toHaveLength(2);
    await click("Download CSV");
    expect(parseCsv((await lastFile()).text)).toHaveLength(1002);
  });

  it("shows Loading... first", async () => {
    render(<StockView />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading...");
    await settle();
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
  });

  it("a failed first load says so and Try again loads again", async () => {
    backend.override = () => ({ status: 500, body: { code: "XX000" } });
    await open("low");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the list",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    backend.override = null;
    backend.lowStock = [named("Rice")];
    await click("Try again");
    expect(screen.getByText("Rice")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["a body that is not an array", {}],
    ["a decimal stock", [lowRow({ total_stock: 2.5 })]],
    ["a negative threshold", [lowRow({ reorder_threshold: -1 })]],
    ["a name that is a number", [{ ...lowRow(), name: 5 }]],
  ])("%s is shown as Could not load, never a half list", async (_n, body) => {
    backend.override = (call) =>
      call.url.includes("admin_low_stock") ? { status: 200, body } : undefined;
    await open("low");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the list",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("a failed refresh keeps the last list and says so; a good one clears it", async () => {
    backend.lowStock = [named("Rice")];
    await open("low");
    backend.override = () => "network";
    await click("Refresh");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh. Showing the last list",
    );
    expect(screen.getByText("Rice")).toBeInTheDocument();
    backend.override = null;
    await click("Refresh");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a session that ended shows the message with a link and keeps the rows", async () => {
    backend.lowStock = [named("Rice")];
    await open("low");
    backend.fake.revoked.add(ADMIN_TOKEN);
    await click("Refresh");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(screen.getByText("Rice")).toBeInTheDocument();
  });

  it("a 403 never shows data, not even the old rows", async () => {
    backend.lowStock = [named("Rice")];
    await open("low");
    backend.fake.role = "cashier";
    await click("Refresh");
    expect(screen.queryByText("Rice")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the list",
    );
  });

  it("drops a late older answer", async () => {
    backend.lowStock = [named("New")];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    backend.override = (call) => {
      if (!call.url.includes("admin_low_stock") || !first) return undefined;
      first = false;
      return gate.then(() => ({
        status: 200,
        body: [lowRow({ name: "Old" })],
      }));
    };
    render(<StockView />);
    await settle();
    await click("Refresh");
    expect(screen.getByText("New")).toBeInTheDocument();
    release();
    await settle();
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.queryByText("Old")).not.toBeInTheDocument();
  });

  it("does not poll", async () => {
    await open("low");
    const n = backend.restPaths().length;
    await advance(10 * 60_000);
    expect(backend.restPaths()).toHaveLength(n);
  });

  it("logs and renders no token through a whole flow", async () => {
    backend.lowStock = [named("Rice")];
    let html = "";
    const logged = await captureConsole(async () => {
      const { container } = await open("low");
      await click("Refresh");
      await click("Download CSV");
      backend.override = () => ({ status: 500, body: { code: "XX000" } });
      await click("Refresh");
      html = container.innerHTML;
    });
    expect(logged).not.toContain(ADMIN_TOKEN);
    expect(html).not.toContain(ADMIN_TOKEN);
  });
});

// ---- shopping list ------------------------------------------------------------

const buy = (name: string, over: Parameters<typeof shoppingRow>[0] = {}) =>
  shoppingRow({ name, id: newId(), ...over });

const clipboard = (impl: (text: string) => Promise<void>) => {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
};

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("Shopping list page", () => {
  it("has the heading, the columns and a row with Buy 6 for target 10, stock 4", async () => {
    backend.shopping = [
      buy("Rice", { total_stock: 4, target_stock: 10, quantity_needed: 6 }),
    ];
    await open("shopping");
    expect(
      screen.getByRole("heading", { level: 1, name: "Shopping list" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["Item", "Unit", "Buy", "Stock", "Target"]);
    expect(
      within(screen.getAllByRole("row")[1] as HTMLElement)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Rice", "50kg bag", "6", "4", "10"]);
    expect(backend.restPaths()).toEqual([
      "admin_shopping_list?select=id,name,unit,total_stock,target_stock,quantity_needed&order=name.asc,id.asc&limit=1000&offset=0",
    ]);
  });

  it("stock 0 and target 10 shows Buy 10; stock 7, target 10 shows Buy 3", async () => {
    backend.shopping = [
      buy("Rice", { total_stock: 0, target_stock: 10, quantity_needed: 10 }),
      buy("Sugar", { total_stock: 7, target_stock: 10, quantity_needed: 3 }),
    ];
    await open("shopping");
    const buyCell = (n: string) =>
      within(screen.getByText(n).closest("tr") as HTMLElement).getAllByRole(
        "cell",
      )[2]?.textContent;
    expect(buyCell("Rice")).toBe("10");
    expect(buyCell("Sugar")).toBe("3");
  });

  it("links to the low stock page and marks itself current", async () => {
    await open("shopping");
    const nav = screen.getByRole("navigation", { name: "Stock pages" });
    const [low, shopping] = within(nav).getAllByRole("link");
    expect(low).toHaveAttribute("href", "/stock");
    expect(low).not.toHaveAttribute("aria-current");
    expect(shopping).toHaveAttribute("aria-current", "page");
  });

  it("Copy list writes the exact text with the UTC date", async () => {
    backend.shopping = [
      buy("Sugar 1kg", {
        unit: "1kg bag",
        total_stock: 777,
        target_stock: 888,
        quantity_needed: 4,
      }),
      buy("Rice 50kg", {
        unit: "50kg bag",
        total_stock: 555,
        target_stock: 666,
        quantity_needed: 12,
      }),
    ];
    vi.setSystemTime(new Date("2026-11-18T23:59:59Z"));
    const write = clipboard(async () => {});
    await open("shopping");
    await click("Copy list");
    expect(write).toHaveBeenCalledTimes(1);
    const text = write.mock.calls[0]?.[0] as string;
    expect(text).toBe(
      "Shopping list 2026-11-18\n\nRice 50kg (50kg bag): 12\nSugar 1kg (1kg bag): 4",
    );
    for (const absent of ["GHS", "777", "888", "555", "666"])
      expect(text).not.toContain(absent);
    expect(text.endsWith("\n")).toBe(false);
  });

  it("copies all 1001 items", async () => {
    backend.shopping = Array.from({ length: 1001 }, (_, i) =>
      buy(`Item ${String(i).padStart(4, "0")}`, {
        unit: "bag",
        quantity_needed: i + 1,
      }),
    );
    const write = clipboard(async () => {});
    await open("shopping");
    await click("Copy list");
    const text = write.mock.calls[0]?.[0] as string;
    const lines = text.split("\n");
    expect(lines).toHaveLength(2 + 1001);
    expect(lines[0]).toBe("Shopping list 2026-11-22");
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe("Item 0000 (bag): 1");
    expect(lines[1002]).toBe("Item 1000 (bag): 1001");
  });

  it("shows Copied in a polite live region and clears it after 3 s", async () => {
    backend.shopping = [buy("Rice")];
    clipboard(async () => {});
    await open("shopping");
    const live = screen.getByRole("status");
    expect(live).toHaveTextContent("");
    await click("Copy list");
    expect(screen.getByText("Copied")).toBeInTheDocument();
    expect(screen.getByText("Copied").closest("[role=status]")).not.toBeNull();
    await advance(2900);
    expect(screen.getByText("Copied")).toBeInTheDocument();
    await advance(200);
    expect(screen.queryByText("Copied")).not.toBeInTheDocument();
  });

  it("clears Copied when the list changes", async () => {
    backend.shopping = [buy("Rice")];
    clipboard(async () => {});
    await open("shopping");
    await click("Copy list");
    expect(screen.getByText("Copied")).toBeInTheDocument();
    await click("Refresh");
    expect(screen.queryByText("Copied")).not.toBeInTheDocument();
  });

  it("a refused clipboard shows an alert and the table stays", async () => {
    backend.shopping = [buy("Rice")];
    clipboard(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    await open("shopping");
    await click("Copy list");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not copy. Select the list and copy it by hand.",
    );
    expect(screen.queryByText("Copied")).not.toBeInTheDocument();
    expect(screen.getByText("Rice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy list" })).toBeEnabled();
  });

  it("no clipboard at all (insecure context) shows the same alert", async () => {
    backend.shopping = [buy("Rice")];
    await open("shopping");
    expect(navigator.clipboard).toBeUndefined();
    await click("Copy list");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not copy. Select the list and copy it by hand.",
    );
  });

  it("two clicks in the same frame write once; the button is disabled while pending", async () => {
    backend.shopping = [buy("Rice")];
    let done!: () => void;
    const write = clipboard(() => new Promise<void>((r) => (done = r)));
    await open("shopping");
    const button = screen.getByRole("button", { name: "Copy list" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    await act(async () => done());
    await settle();
    expect(button).toBeEnabled();
    expect(screen.getByText("Copied")).toBeInTheDocument();
    await click("Copy list");
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("with no rows says Nothing to buy, disables Copy and downloads the header only", async () => {
    const write = clipboard(async () => {});
    await open("shopping");
    expect(screen.getByText("Nothing to buy")).toBeInTheDocument();
    const copy = screen.getByRole("button", { name: "Copy list" });
    expect(copy).toBeDisabled();
    fireEvent.click(copy);
    await settle();
    expect(write).not.toHaveBeenCalled();
    await click("Download CSV");
    expect((await lastFile()).text).toBe(
      "name,unit,quantity_needed,stock,target\r\n",
    );
  });

  it("after a Refresh that returns no rows the same applies", async () => {
    backend.shopping = [buy("Rice")];
    clipboard(async () => {});
    await open("shopping");
    expect(screen.getByRole("button", { name: "Copy list" })).toBeEnabled();
    backend.shopping = [];
    await click("Refresh");
    expect(screen.getByText("Nothing to buy")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy list" })).toBeDisabled();
    await click("Download CSV");
    expect((await lastFile()).text).toBe(
      "name,unit,quantity_needed,stock,target\r\n",
    );
  });

  it("copies the list as currently shown: a Refresh that changes a quantity", async () => {
    backend.shopping = [buy("Rice", { unit: "bag", quantity_needed: 6 })];
    const write = clipboard(async () => {});
    await open("shopping");
    backend.shopping = [
      buy("Rice", { unit: "bag", quantity_needed: 9, total_stock: 1 }),
    ];
    await click("Refresh");
    await click("Copy list");
    expect(write.mock.calls[0]?.[0]).toBe(
      "Shopping list 2026-11-22\n\nRice (bag): 9",
    );
  });

  it("downloads the table as CSV in the order shown", async () => {
    backend.shopping = [
      buy("Sugar", {
        unit: "bag",
        total_stock: 1,
        target_stock: 5,
        quantity_needed: 4,
      }),
      buy("-Rice", {
        unit: "50kg bag",
        total_stock: 0,
        target_stock: 10,
        quantity_needed: 10,
      }),
    ];
    await open("shopping");
    await click("Download CSV");
    const file = await lastFile();
    expect(file.name).toBe("shopping-list-2026-11-22.csv");
    expect(parseCsv(file.text)).toEqual([
      ["name", "unit", "quantity_needed", "stock", "target"],
      ["'-Rice", "50kg bag", "10", "0", "10"],
      ["Sugar", "bag", "4", "1", "5"],
    ]);
  });

  it("has a print header, a Print button that prints once and keeps the table selectable", async () => {
    backend.shopping = [buy("Rice")];
    const { container } = await open("shopping");
    expect(container.querySelector(".print-only")?.textContent).toBe(
      "Shopping list" + "As of 2026-11-22",
    );
    expect(container.querySelector(".selectable")).not.toBeNull();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await click("Print");
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("shows 1001 rows, and a failed first load says Could not load the list", async () => {
    backend.shopping = Array.from({ length: 1001 }, (_, i) =>
      buy(`Item ${String(i).padStart(4, "0")}`),
    );
    await open("shopping");
    expect(screen.getByText("1001 items")).toBeInTheDocument();
    expect(backend.restPaths()).toHaveLength(2);
  });

  it("a failed first load says Could not load the list with Try again", async () => {
    backend.override = () => "network";
    await open("shopping");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the list",
    );
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("logs no token through a flow with a copy", async () => {
    backend.shopping = [buy("Rice")];
    clipboard(async () => {});
    const logged = await captureConsole(async () => {
      await open("shopping");
      await click("Copy list");
      await click("Refresh");
    });
    expect(logged).not.toContain(ADMIN_TOKEN);
  });
});
