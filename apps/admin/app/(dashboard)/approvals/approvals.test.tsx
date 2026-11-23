import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer } from "../../lib/test/fake-supabase";
import {
  ADMIN_TOKEN,
  flag,
  installBackend,
  newId,
  submission,
  type Backend,
  type RawSubmission,
} from "../../lib/test/backend";
import { resetStore, store } from "../../lib/test/next-mocks";
import {
  advance,
  captureConsole,
  cardOf,
  FAKE,
  inCard,
  setTabVisible,
  settle,
} from "../../lib/test/ui";
import { ApprovalsView } from "./approvals-view";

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
  backend = installBackend();
});

afterEach(() => {
  vi.useRealTimers();
  setTabVisible(true);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A submission of an item with its own name, so a test can find its card. */
function sub(name: string, over: Partial<RawSubmission> = {}): RawSubmission {
  const base = submission(over);
  return { ...base, items: { ...base.items, name, ...over.items } };
}

function load(rows: RawSubmission[]) {
  backend.submissions = rows;
}

async function open(rows: RawSubmission[]) {
  load(rows);
  const view = render(<ApprovalsView />);
  await screen.findByText(/waiting|nothing waiting/);
  return view;
}

const type = (el: HTMLElement, value: string) =>
  fireEvent.change(el, { target: { value } });
const priceField = (card: HTMLElement) =>
  inCard(card).getByLabelText("Selling price (GHS)") as HTMLInputElement;

const GATE = () => {
  let release!: () => void;
  const open = new Promise<void>((resolve) => (release = resolve));
  return { open, release };
};

describe("A. list", () => {
  it("has the heading Approvals and asks for exactly the phone's request plus the GPS columns", async () => {
    await open([sub("Tomato Paste")]);
    expect(
      screen.getByRole("heading", { level: 1, name: "Approvals" }),
    ).toBeInTheDocument();
    const [queue] = backend.fake.callsTo("rest");
    expect(queue.url).toBe(
      "http://supabase.test/rest/v1/purchase_submissions?select=id,mode,quantity,unit_cost,total_paid,photo_path,buyer_id,captured_at,created_at,gps_latitude,gps_longitude,items(id,name,unit,barcode,created_by,creator:profiles!created_by(role),inventory_batches(count))&status=eq.pending&order=created_at.asc,id.asc&limit=20",
    );
    expect(queue.headers.Prefer).toBe("count=exact");
    // The user's own token and the anon key, nothing else
    expect(queue.headers.Authorization).toBe(`Bearer ${ADMIN_TOKEN}`);
    expect(queue.headers.apikey).toBe("anon-key-for-tests");
  });

  it("lists oldest first (ties by id) and says how many are waiting", async () => {
    const a = sub("Beans", { id: newId(), created_at: "2026-11-16T10:05:00Z" });
    const b = sub("Rice", { id: newId(), created_at: "2026-11-16T10:05:00Z" });
    const c = sub("Oil", { created_at: "2026-11-16T10:00:00Z" });
    await open([b, a, c]);
    expect(screen.getByText("3 waiting")).toBeInTheDocument();
    const names = screen
      .getAllByRole("article")
      .map((el) => el.querySelector("strong")?.textContent);
    expect(names).toEqual([
      "Oil (400g tin)",
      "Beans (400g tin)",
      "Rice (400g tin)",
    ]);
  });

  it("shows a Melchior row", async () => {
    await open([sub("Tomato Paste")]);
    const card = cardOf("Tomato Paste (400g tin)");
    const c = inCard(card);
    expect(c.getByText("Melchior")).toBeInTheDocument();
    expect(c.getByText("Buyer 3f9a1c2e")).toBeInTheDocument();
    expect(c.getByText("Quantity: 12")).toBeInTheDocument();
    expect(c.getByText("Unit cost: GHS 12.50")).toBeInTheDocument();
    expect(c.getByText("Barcode: 5449000000996")).toBeInTheDocument();
    expect(c.getByText("GPS: 5.60370, -0.18700")).toBeInTheDocument();
    expect(c.queryByText(/Total paid/)).not.toBeInTheDocument();
    expect(c.queryByRole("img")).not.toBeInTheDocument();
    // The buyer id is cut to 8 characters, never shown whole
    expect(card.textContent).not.toContain("3f9a1c2e-1111");
  });

  it("shows `Barcode: none` and `GPS: not recorded`", async () => {
    const row = sub("Tomato Paste", {
      gps_latitude: null,
      gps_longitude: null,
    });
    row.items.barcode = null;
    await open([row]);
    expect(screen.getByText("Barcode: none")).toBeInTheDocument();
    expect(screen.getByText("GPS: not recorded")).toBeInTheDocument();
  });

  it("shows a Makola row with the stored unit cost", async () => {
    await open([
      sub("Tomato Paste", {
        mode: "makola",
        total_paid: 15000,
        unit_cost: 1250,
        quantity: 12,
        photo_path: "b/s.jpg",
      }),
    ]);
    const c = inCard(cardOf("Tomato Paste (400g tin)"));
    expect(c.getByText("Makola")).toBeInTheDocument();
    expect(c.getByText("Total paid: GHS 150.00")).toBeInTheDocument();
    expect(
      c.getByText("Unit cost: GHS 12.50 (calculated)"),
    ).toBeInTheDocument();
    expect(c.queryByText(/Barcode/)).not.toBeInTheDocument();
  });

  it("shows times in the browser's zone: the UTC day and the local day differ", async () => {
    // 14:05 UTC on 16 Nov is 03:05 on 17 Nov in the pinned zone (Pacific/Auckland, UTC+13)
    await open([sub("Tomato Paste")]);
    expect(
      screen.getByText("Submitted 17 Nov 2026, 03:05"),
    ).toBeInTheDocument();
    expect(screen.getByText("Captured 17 Nov 2026, 02:58")).toBeInTheDocument();
    expect(screen.queryByText(/16 Nov 2026/)).not.toBeInTheDocument();
  });

  it("shows `new item` exactly under the phone's rule", async () => {
    const mk = (name: string, creator: string | null, count: number) => {
      const row = sub(name);
      row.items.created_by = creator === null ? null : "u1";
      row.items.creator = creator === null ? null : { role: creator };
      row.items.inventory_batches = [{ count }];
      return row;
    };
    await open([
      mk("Fresh", "buyer", 0),
      mk("Stocked", "buyer", 1),
      mk("Admins", "admin", 0),
      mk("Seeded", null, 0),
    ]);
    expect(
      inCard(cardOf("Fresh (400g tin)")).getByText("new item"),
    ).toBeInTheDocument();
    for (const n of ["Stocked", "Admins", "Seeded"])
      expect(
        inCard(cardOf(`${n} (400g tin)`)).queryByText("new item"),
      ).not.toBeInTheDocument();
  });

  it("shows the suspect-photo line for each reason, and none without a flag", async () => {
    const rows = [
      sub("Dup", { mode: "makola", total_paid: 100, photo_path: "p/1.jpg" }),
      sub("Future", { mode: "makola", total_paid: 100, photo_path: "p/2.jpg" }),
      sub("Zero", { mode: "makola", total_paid: 100, photo_path: "p/3.jpg" }),
      sub("Missing", {
        mode: "makola",
        total_paid: 100,
        photo_path: "p/4.jpg",
      }),
      sub("Unknown", {
        mode: "makola",
        total_paid: 100,
        photo_path: "p/5.jpg",
      }),
      sub("Empty", { mode: "makola", total_paid: 100, photo_path: "p/6.jpg" }),
      sub("NoReasons", {
        mode: "makola",
        total_paid: 100,
        photo_path: "p/7.jpg",
      }),
      sub("Clean", { mode: "makola", total_paid: 100, photo_path: "p/8.jpg" }),
    ];
    const details = [
      { reasons: ["duplicate_hash", "time_gap"], gap_seconds: 90000 },
      { reasons: ["time_gap"], gap_seconds: -400 },
      { reasons: ["time_gap"], gap_seconds: 0 },
      { reasons: ["time_gap"] },
      { reasons: ["x"] },
      { reasons: [] },
      {},
    ];
    backend.flags = details.map((d, i) =>
      flag({
        type: "photo_suspect",
        reference_type: "submission",
        reference_id: rows[i]!.id,
        details: d,
      }),
    );
    await open(rows);
    const line = (n: string) =>
      inCard(cardOf(`${n} (400g tin)`)).queryByText(/^Suspect photo/)
        ?.textContent;
    expect(line("Dup")).toBe(
      "Suspect photo: same photo as an earlier submission; photo taken more than 24 h before upload",
    );
    expect(line("Future")).toBe("Suspect photo: photo time is in the future");
    expect(line("Zero")).toBe(
      "Suspect photo: photo time does not match the upload",
    );
    expect(line("Missing")).toBe(
      "Suspect photo: photo time does not match the upload",
    );
    expect(line("Unknown")).toBe("Suspect photo: unknown reason (x)");
    expect(line("Empty")).toBe("Suspect photo: reason unknown");
    expect(line("NoReasons")).toBe("Suspect photo: reason unknown");
    expect(line("Clean")).toBeUndefined();
    expect(screen.getAllByRole("alert").length).toBeGreaterThanOrEqual(7);
  });

  it("asks for the flags of the rows loaded, and not at all for an empty list", async () => {
    const a = sub("Beans");
    const b = sub("Rice");
    await open([a, b]);
    const paths = backend.restPaths();
    expect(paths).toHaveLength(2);
    expect(paths[1]).toBe(
      `flags?select=reference_id,details&type=eq.photo_suspect&status=eq.open&reference_type=eq.submission&reference_id=in.(${[a.id, b.id].sort().join(",")})`,
    );
  });

  it("an empty queue says `nothing waiting` and makes no flags request", async () => {
    await open([]);
    expect(screen.getByText("nothing waiting")).toBeInTheDocument();
    expect(screen.queryByText(/\d+ waiting/)).not.toBeInTheDocument();
    expect(backend.restPaths()).toHaveLength(1);
  });

  it("more than 20 waiting shows the oldest 20 of 57 and asks for limit=20", async () => {
    backend.override = (call) => {
      if (!call.url.includes("purchase_submissions")) return undefined;
      return {
        status: 206,
        headers: { "Content-Range": "0-19/57" },
        body: Array.from({ length: 20 }, (_, i) => sub(`Item ${i}`)),
      };
    };
    render(<ApprovalsView />);
    expect(
      await screen.findByText("Showing the oldest 20 of 57 waiting"),
    ).toBeInTheDocument();
    expect(backend.restPaths()[0]).toContain("limit=20");
  });

  it("shows Loading... first, then an error with Try again that loads again", async () => {
    const gate = GATE();
    let fail = true;
    backend.override = (call) => {
      if (!call.url.includes("purchase_submissions")) return undefined;
      if (!fail) return undefined;
      return gate.open.then((): Answer => ({ status: 500, body: {} }));
    };
    render(<ApprovalsView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    gate.release();
    expect(
      await screen.findByText("Could not load submissions"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
    fail = false;
    load([sub("Beans")]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1 waiting")).toBeInTheDocument();
  });

  it.each([
    [
      "a body that is not an array",
      { status: 200, headers: { "Content-Range": "*/0" }, body: { a: 1 } },
    ],
    ["a missing Content-Range", { status: 200, body: [] }],
    [
      "a non-integer quantity",
      {
        status: 200,
        headers: { "Content-Range": "0-0/1" },
        body: [sub("X", { quantity: 1.5 })],
      },
    ],
  ] as const)("%s gives the same error state", async (_name, answer) => {
    backend.override = (call) =>
      call.url.includes("purchase_submissions") ? answer : undefined;
    render(<ApprovalsView />);
    expect(
      await screen.findByText("Could not load submissions"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });
});

describe("B. photo (Makola)", () => {
  const makola = (name = "Tomato Paste") =>
    sub(name, {
      mode: "makola",
      total_paid: 15000,
      photo_path: "3f9a1c2e/sub-1.jpg",
    });

  it("signs the path for 300 s and shows a large photo with alt text, never the URL as text", async () => {
    const { container } = await open([makola()]);
    const img = await screen.findByAltText("Photo for Tomato Paste");
    expect(backend.signs).toEqual(["purchase-photos/3f9a1c2e/sub-1.jpg"]);
    expect(backend.fake.callsTo("sign")[0]!.body).toEqual({ expiresIn: 300 });
    expect(img.getAttribute("src")).toBe(
      "http://supabase.test/storage/v1/object/sign/purchase-photos/3f9a1c2e/sub-1.jpg?token=SIGNED-TOKEN-1",
    );
    expect(container.textContent).not.toContain("SIGNED-TOKEN");
    expect(container.textContent).not.toContain("object/sign");
    // The photo is a button
    expect(
      screen.getByRole("button", { name: "Photo for Tomato Paste" }),
    ).toBeInTheDocument();
  });

  it("shows Loading photo... while the URL is signed", async () => {
    const gate = GATE();
    backend.override = (call) =>
      call.url.includes("/object/sign/")
        ? gate.open.then((): Answer => ({
            status: 200,
            body: { signedURL: "/object/sign/purchase-photos/x.jpg?token=T" },
          }))
        : undefined;
    await open([makola()]);
    expect(screen.getByText("Loading photo...")).toBeInTheDocument();
    gate.release();
    expect(
      await screen.findByAltText("Photo for Tomato Paste"),
    ).toBeInTheDocument();
  });

  it("an image error shows `Photo could not be loaded`, and Retry signs a new, different URL", async () => {
    await open([makola()]);
    const img = await screen.findByAltText("Photo for Tomato Paste");
    const first = img.getAttribute("src");
    fireEvent.error(img);
    expect(screen.getByText("Photo could not be loaded")).toBeInTheDocument();
    expect(
      screen.queryByAltText("Photo for Tomato Paste"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const again = await screen.findByAltText("Photo for Tomato Paste");
    expect(again.getAttribute("src")).not.toBe(first);
    expect(backend.signs).toHaveLength(2);
  });

  it("a sign error (and no answer) shows the same state, and Retry works", async () => {
    let status = 500;
    backend.override = (call) =>
      call.url.includes("/object/sign/") && status !== 200
        ? { status, body: { statusCode: "500" } }
        : undefined;
    await open([makola()]);
    expect(
      await screen.findByText("Photo could not be loaded"),
    ).toBeInTheDocument();
    status = 200;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByAltText("Photo for Tomato Paste"),
    ).toBeInTheDocument();
  });

  it("no photo path shows `No photo`", async () => {
    await open([
      sub("Tomato Paste", {
        mode: "makola",
        total_paid: 100,
        photo_path: null,
      }),
    ]);
    expect(screen.getByText("No photo")).toBeInTheDocument();
    expect(backend.signs).toEqual([]);
  });

  it("clicking the photo opens a modal dialog with Close; Escape and Close close it and focus returns", async () => {
    await open([makola()]);
    const button = await screen.findByRole("button", {
      name: "Photo for Tomato Paste",
    });
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() =>
      expect(screen.getAllByAltText("Photo for Tomato Paste")).toHaveLength(2),
    );
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("keeps Tab inside the dialog", async () => {
    await open([makola()]);
    fireEvent.click(
      await screen.findByRole("button", { name: "Photo for Tomato Paste" }),
    );
    await waitFor(() =>
      expect(screen.getAllByAltText("Photo for Tomato Paste")).toHaveLength(2),
    );
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(close).toHaveFocus();
  });

  it("opening the full-size view reuses a URL under 240 s and signs again after that", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([makola()]);
    render(<ApprovalsView />);
    await settle();
    const open = () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: "Photo for Tomato Paste" })[0]!,
      );
    };
    expect(backend.signs).toHaveLength(1);
    await advance(200_000);
    open();
    await settle();
    expect(backend.signs).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await advance(60_000);
    open();
    expect(screen.getAllByText("Loading photo...").length).toBeGreaterThan(0);
    await settle();
    expect(backend.signs).toHaveLength(2);
    expect(screen.getAllByAltText("Photo for Tomato Paste").length).toBe(2);
  });

  it("a list refresh does not sign again", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([makola()]);
    render(<ApprovalsView />);
    await settle();
    await advance(10_000);
    await advance(10_000);
    expect(
      backend.restPaths().filter((p) => p.startsWith("purchase_submissions"))
        .length,
    ).toBeGreaterThanOrEqual(3);
    expect(backend.signs).toHaveLength(1);
  });

  it("is two columns of at least 400 x 300 px, side by side from 900 px (CSS rules)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const css = readFileSync(join(__dirname, "../../globals.css"), "utf8");
    expect(css).toMatch(/\.photo-image \{[^}]*min-width: 400px[^}]*\}/);
    expect(css).toMatch(/\.photo-image \{[^}]*min-height: 300px[^}]*\}/);
    expect(css).toMatch(/\.photo-image \{[^}]*object-fit: contain[^}]*\}/);
    expect(css).toMatch(
      /@media \(min-width: 900px\) \{\s*\.card-photo \{[^}]*grid-template-columns: minmax\(400px, 5fr\) minmax\(0, 6fr\)/,
    );
    expect(css).toMatch(/overflow-wrap: anywhere/);
  });
});

describe("C. selling price and margin", () => {
  it.each([
    ["", "Enter the selling price"],
    ["0", "Selling price must be more than 0"],
    ["0.00", "Selling price must be more than 0"],
    ["-5", "Enter the selling price as a number, for example 12.50"],
    ["abc", "Enter the selling price as a number, for example 12.50"],
    ["1.234", "Use at most 2 decimal places"],
    ["12,5", "Do not use commas. Write 12.50"],
    ["1e3", "Enter the selling price as a number, for example 12.50"],
    [".", "Enter the selling price as a number, for example 12.50"],
    ["90071992547409.92", "Selling price is too large"],
  ])("%j shows %j and sends nothing", async (text, error) => {
    await open([sub("Tomato Paste")]);
    const card = cardOf("Tomato Paste (400g tin)");
    if (text !== "") type(priceField(card), text);
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    expect(inCard(card).getByRole("alert")).toHaveTextContent(error);
    await settle(2);
    expect(backend.rpcCalls).toEqual([]);
    expect(backend.apiCalls.filter((c) => c.includes("action"))).toEqual([]);
  });

  it("starts empty, with no error until something is typed", async () => {
    await open([sub("Tomato Paste")]);
    const card = cardOf("Tomato Paste (400g tin)");
    expect(priceField(card).value).toBe("");
    expect(inCard(card).queryByRole("alert")).not.toBeInTheDocument();
    expect(inCard(card).queryByText(/Margin/)).not.toBeInTheDocument();
  });

  it.each([
    ["12.5", 1250],
    ["12.50", 1250],
    ["0.01", 1],
  ])("%s is sent as %i pesewas", async (text, pesewas) => {
    await open([sub("Tomato Paste")]);
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), text);
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(backend.rpcCalls).toHaveLength(1));
    expect(backend.rpcCalls[0]!.body.selling_price).toBe(pesewas);
    expect(Number.isInteger(backend.rpcCalls[0]!.body.selling_price)).toBe(
      true,
    );
  });

  it("updates the margin lines on every keystroke", async () => {
    await open([sub("Tomato Paste", { unit_cost: 1000 })]);
    const card = cardOf("Tomato Paste (400g tin)");
    const c = inCard(card);
    const field = priceField(card);
    type(field, "1");
    expect(c.getByText("Margin per unit: -GHS 9.00")).toBeInTheDocument();
    expect(c.getByText("Margin: -900.0%")).toBeInTheDocument();
    expect(c.getByRole("alert")).toHaveTextContent(
      "Warning: this price is below the cost. You will lose GHS 9.00 on each unit.",
    );
    type(field, "12");
    expect(c.getByText("Margin per unit: GHS 2.00")).toBeInTheDocument();
    expect(c.getByText("Margin: 16.7%")).toBeInTheDocument();
    type(field, "12.");
    expect(c.getByText("Margin per unit: GHS 2.00")).toBeInTheDocument();
    type(field, "12.5");
    expect(c.getByText("Margin per unit: GHS 2.50")).toBeInTheDocument();
    expect(c.getByText("Margin: 20.0%")).toBeInTheDocument();
    expect(c.queryByText(/Warning/)).not.toBeInTheDocument();
  });

  it.each([
    [1000, "10.00", "Margin per unit: GHS 0.00", "Margin: 0.0%", null],
    [0, "5", "Margin per unit: GHS 5.00", "Margin: 100.0%", null],
    [
      1250,
      "10",
      "Margin per unit: -GHS 2.50",
      "Margin: -25.0%",
      "Warning: this price is below the cost. You will lose GHS 2.50 on each unit.",
    ],
    [1999, "20", "Margin per unit: GHS 0.01", "Margin: 0.1%", null],
    [
      2001,
      "20",
      "Margin per unit: -GHS 0.01",
      "Margin: -0.1%",
      "Warning: this price is below the cost. You will lose GHS 0.01 on each unit.",
    ],
    [
      10001,
      "100",
      "Margin per unit: -GHS 0.01",
      "Margin: 0.0%",
      "Warning: this price is below the cost. You will lose GHS 0.01 on each unit.",
    ],
  ])(
    "cost %i, price %s: %s, %s",
    async (cost, price, perUnit, percent, warning) => {
      await open([sub("Tomato Paste", { unit_cost: cost })]);
      const card = cardOf("Tomato Paste (400g tin)");
      type(priceField(card), price);
      const c = inCard(card);
      expect(c.getByText(perUnit)).toBeInTheDocument();
      expect(c.getByText(percent)).toBeInTheDocument();
      if (warning === null)
        expect(c.queryByText(/Warning/)).not.toBeInTheDocument();
      else expect(c.getByRole("alert")).toHaveTextContent(warning);
    },
  );

  it("approves below the cost: the warning does not block", async () => {
    await open([sub("Tomato Paste", { unit_cost: 1250 })]);
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "10");
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Approved Tomato Paste at GHS 10.00"),
    ).toBeInTheDocument();
    expect(backend.rpcCalls[0]!.body.selling_price).toBe(1000);
  });
});

describe("D. approve", () => {
  async function approveOne(over: Partial<RawSubmission> = {}) {
    await open([sub("Tomato Paste", over), sub("Other Beans")]);
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "12.50");
    return card;
  }

  it("sends the integer price, removes the row at once and announces it politely", async () => {
    const card = await approveOne();
    const id = backend.submissions.find(
      (s) => s.items.name === "Tomato Paste",
    )!.id;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    const message = await screen.findByText(
      "Approved Tomato Paste at GHS 12.50",
    );
    expect(message.closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(
      screen.queryByText("Tomato Paste (400g tin)"),
    ).not.toBeInTheDocument();
    expect(backend.rpcCalls).toEqual([
      {
        name: "approve_submission",
        body: { submission_id: id, selling_price: 1250 },
      },
    ]);
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
    expect(screen.getByText("Other Beans (400g tin)")).toBeInTheDocument();
  });

  it("the message can be dismissed", async () => {
    const card = await approveOne();
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await screen.findByText("Approved Tomato Paste at GHS 12.50");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/^Approved/)).not.toBeInTheDocument();
  });

  const cases: [string, Answer, string, boolean][] = [
    [
      "55000 removes the row",
      { status: 500, body: { code: "55000" } },
      "Already actioned",
      true,
    ],
    [
      "P0002 removes the row",
      { status: 500, body: { code: "P0002" } },
      "Submission not found",
      true,
    ],
    [
      "42501 keeps the row",
      { status: 403, body: { code: "42501" } },
      "You are not allowed to do this",
      false,
    ],
    [
      "22023 keeps the row",
      { status: 400, body: { code: "22023" } },
      "The price was rejected. Check it and try again",
      false,
    ],
    [
      "another failure keeps the row",
      { status: 500, body: { code: "XX000" } },
      "Something went wrong. Try again.",
      false,
    ],
    [
      "no answer keeps the row",
      "network" as never,
      "No answer from the server. Try again.",
      false,
    ],
  ];
  it.each(cases)("%s", async (_name, answer, message, removed) => {
    const card = await approveOne();
    backend.override = (call) =>
      call.url.includes("rpc/approve_submission") ? answer : undefined;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    if (removed)
      expect(
        screen.queryByText("Tomato Paste (400g tin)"),
      ).not.toBeInTheDocument();
    else {
      expect(screen.getByText("Tomato Paste (400g tin)")).toBeInTheDocument();
      expect(priceField(card).value).toBe("12.50");
      expect(
        inCard(card).getByRole("button", { name: "Approve" }),
      ).toBeEnabled();
    }
  });

  it("after no answer, Approve again works: two requests in all", async () => {
    const card = await approveOne();
    let first = true;
    backend.override = (call) => {
      if (!call.url.includes("rpc/approve_submission")) return undefined;
      if (first) {
        first = false;
        return "network";
      }
      return undefined;
    };
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await screen.findByText("No answer from the server. Try again.");
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Approved Tomato Paste at GHS 12.50"),
    ).toBeInTheDocument();
    expect(
      backend.fake
        .callsTo("rest")
        .filter((c) => c.url.includes("rpc/approve_submission")),
    ).toHaveLength(2);
  });

  it("a server that hangs ends as no answer (timeout)", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Tomato Paste")]);
    render(<ApprovalsView />);
    await settle();
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "12.50");
    backend.override = (call) =>
      call.url.includes("rpc/approve_submission") ? "hang" : undefined;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await advance(11_000);
    expect(
      screen.getByText("No answer from the server. Try again."),
    ).toBeInTheDocument();
    expect(priceField(card).value).toBe("12.50");
  });
});

describe("E. reject", () => {
  async function openReject() {
    await open([sub("Tomato Paste"), sub("Other Beans")]);
    const card = cardOf("Tomato Paste (400g tin)");
    fireEvent.click(inCard(card).getByRole("button", { name: "Reject" }));
    return card;
  }
  const reasonField = (card: HTMLElement) =>
    inCard(card).getByLabelText("Reason for rejecting") as HTMLTextAreaElement;

  it("opens `Reason for rejecting`; empty and spaces show `Enter a reason` and send nothing", async () => {
    const card = await openReject();
    fireEvent.click(
      inCard(card).getByRole("button", { name: "Confirm reject" }),
    );
    expect(inCard(card).getByRole("alert")).toHaveTextContent("Enter a reason");
    type(reasonField(card), "   ");
    fireEvent.click(
      inCard(card).getByRole("button", { name: "Confirm reject" }),
    );
    expect(inCard(card).getByRole("alert")).toHaveTextContent("Enter a reason");
    await settle(2);
    expect(backend.rpcCalls).toEqual([]);
  });

  it("Cancel closes the box and clears the text", async () => {
    const card = await openReject();
    type(reasonField(card), "Blurry");
    fireEvent.click(inCard(card).getByRole("button", { name: "Cancel" }));
    expect(
      inCard(card).queryByLabelText("Reason for rejecting"),
    ).not.toBeInTheDocument();
    fireEvent.click(inCard(card).getByRole("button", { name: "Reject" }));
    expect(reasonField(card).value).toBe("");
  });

  it("stops at 500 characters and sends 500", async () => {
    const card = await openReject();
    expect(reasonField(card)).toHaveAttribute("maxlength", "500");
    type(reasonField(card), "x".repeat(500));
    fireEvent.click(
      inCard(card).getByRole("button", { name: "Confirm reject" }),
    );
    await waitFor(() => expect(backend.rpcCalls).toHaveLength(1));
    expect(String(backend.rpcCalls[0]!.body.reason)).toHaveLength(500);
  });

  it("sends the trimmed reason, removes the row and says `Rejected Tomato Paste`", async () => {
    const card = await openReject();
    const id = backend.submissions.find(
      (s) => s.items.name === "Tomato Paste",
    )!.id;
    type(reasonField(card), "  Blurry photo  ");
    fireEvent.click(
      inCard(card).getByRole("button", { name: "Confirm reject" }),
    );
    expect(
      await screen.findByText("Rejected Tomato Paste"),
    ).toBeInTheDocument();
    expect(backend.rpcCalls).toEqual([
      {
        name: "reject_submission",
        body: { submission_id: id, reason: "Blurry photo" },
      },
    ]);
    expect(
      screen.queryByText("Tomato Paste (400g tin)"),
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      { status: 500, body: { code: "55000" } } as Answer,
      "Already actioned",
      true,
    ],
    [
      { status: 400, body: { code: "22023" } } as Answer,
      "Enter a reason",
      false,
    ],
    ["network" as never, "No answer from the server. Try again.", false],
  ])("answer %# gives %s", async (answer, message, removed) => {
    const card = await openReject();
    type(reasonField(card), "Blurry photo");
    backend.override = (call) =>
      call.url.includes("rpc/reject_submission") ? answer : undefined;
    fireEvent.click(
      inCard(card).getByRole("button", { name: "Confirm reject" }),
    );
    expect(await screen.findByText(message)).toBeInTheDocument();
    if (!removed) {
      expect(reasonField(card).value).toBe("Blurry photo");
      expect(screen.getByText("Tomato Paste (400g tin)")).toBeInTheDocument();
    }
  });
});

describe("F. double click and concurrency", () => {
  it("two clicks on Approve send one request; the card says Approving... with its buttons disabled", async () => {
    await open([sub("Tomato Paste"), sub("Other Beans")]);
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "12.50");
    const gate = GATE();
    backend.override = (call) =>
      call.url.includes("rpc/approve_submission")
        ? gate.open.then(() => undefined as never)
        : undefined;
    const approve = inCard(card).getByRole("button", { name: "Approve" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    const busy = await inCard(card).findByRole("button", {
      name: "Approving...",
    });
    expect(busy).toBeDisabled();
    expect(inCard(card).getByRole("button", { name: "Reject" })).toBeDisabled();
    // Other cards stay usable
    const other = cardOf("Other Beans (400g tin)");
    expect(
      inCard(other).getByRole("button", { name: "Approve" }),
    ).toBeEnabled();
    gate.release();
    await screen.findByText("Approved Tomato Paste at GHS 12.50");
    expect(
      backend.fake
        .callsTo("rest")
        .filter((c) => c.url.includes("rpc/approve_submission")),
    ).toHaveLength(1);
  });

  it("two clicks on Confirm reject send one request", async () => {
    await open([sub("Tomato Paste")]);
    const card = cardOf("Tomato Paste (400g tin)");
    fireEvent.click(inCard(card).getByRole("button", { name: "Reject" }));
    type(inCard(card).getByLabelText("Reason for rejecting"), "Blurry");
    const gate = GATE();
    backend.override = (call) =>
      call.url.includes("rpc/reject_submission")
        ? gate.open.then(() => undefined as never)
        : undefined;
    const confirm = inCard(card).getByRole("button", {
      name: "Confirm reject",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(
      await inCard(card).findByRole("button", { name: "Rejecting..." }),
    ).toBeDisabled();
    gate.release();
    await screen.findByText("Rejected Tomato Paste");
    expect(
      backend.fake
        .callsTo("rest")
        .filter((c) => c.url.includes("rpc/reject_submission")),
    ).toHaveLength(1);
  });

  it("a refresh that returns while an approve is in flight does not remove the row", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Tomato Paste"), sub("Other Beans")]);
    render(<ApprovalsView />);
    await settle();
    // Half way to the next refresh, so it comes while the approve is still in flight
    await advance(5_000);
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "12.50");
    const gate = GATE();
    backend.override = (call) =>
      call.url.includes("rpc/approve_submission")
        ? gate.open.then(() => undefined as never)
        : undefined;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await settle();
    // The server has the row gone, as it would once the approve ran; the answer is still held back
    backend.submissions = backend.submissions.filter(
      (s) => s.items.name !== "Tomato Paste",
    );
    await advance(5_000);
    expect(screen.getByText("Tomato Paste (400g tin)")).toBeInTheDocument();
    gate.release();
    await settle();
    expect(
      screen.queryByText("Tomato Paste (400g tin)"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Approved Tomato Paste at GHS 12.50"),
    ).toBeInTheDocument();
  });

  it("a refresh that started before a successful approve does not bring the row back", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    const target = sub("Tomato Paste");
    load([target, sub("Other Beans")]);
    render(<ApprovalsView />);
    await settle();
    const card = cardOf("Tomato Paste (400g tin)");
    type(priceField(card), "12.50");
    // The next queue read is answered with the old list, late
    const gate = GATE();
    const stale = backend.submissions.map((s) => {
      const copy: Record<string, unknown> = { ...s };
      delete copy.status;
      return copy;
    });
    let held = true;
    backend.override = (call) => {
      if (held && call.url.includes("purchase_submissions?"))
        return gate.open.then((): Answer => ({
          status: 200,
          headers: { "Content-Range": "0-1/2" },
          body: stale,
        }));
      return undefined;
    };
    await advance(10_000);
    held = false;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    await settle();
    expect(
      screen.queryByText("Tomato Paste (400g tin)"),
    ).not.toBeInTheDocument();
    gate.release();
    await settle();
    expect(
      screen.queryByText("Tomato Paste (400g tin)"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
  });

  it("a typed-into row actioned elsewhere says `Already actioned: Tomato Paste`; without a draft it just goes", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Tomato Paste"), sub("Quiet Beans"), sub("Other Rice")]);
    render(<ApprovalsView />);
    await settle();
    type(priceField(cardOf("Tomato Paste (400g tin)")), "12");
    // A draft on another row survives every refresh
    type(priceField(cardOf("Other Rice (400g tin)")), "3.5");
    fireEvent.click(
      inCard(cardOf("Other Rice (400g tin)")).getByRole("button", {
        name: "Reject",
      }),
    );
    type(
      inCard(cardOf("Other Rice (400g tin)")).getByLabelText(
        "Reason for rejecting",
      ),
      "Blurry",
    );
    backend.submissions = backend.submissions.filter(
      (s) => !["Tomato Paste", "Quiet Beans"].includes(s.items.name),
    );
    await advance(10_000);
    expect(
      screen.getByText("Already actioned: Tomato Paste"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Quiet Beans/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Already actioned: Quiet/),
    ).not.toBeInTheDocument();
    const rice = cardOf("Other Rice (400g tin)");
    expect(priceField(rice).value).toBe("3.5");
    expect(inCard(rice).getByLabelText("Reason for rejecting")).toHaveValue(
      "Blurry",
    );
    await advance(10_000);
    expect(priceField(rice).value).toBe("3.5");
  });
});

describe("G. refresh", () => {
  it("shows a new submission within 10 s, drops a removed one, and asks 10 s after the last answer", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
    const queueReads = () =>
      backend.restPaths().filter((p) => p.startsWith("purchase_submissions"))
        .length;
    expect(queueReads()).toBe(1);
    backend.submissions.push(
      sub("Rice", { created_at: "2026-11-16T16:00:00Z" }),
    );
    await advance(9_000);
    expect(queueReads()).toBe(1);
    expect(screen.queryByText("Rice (400g tin)")).not.toBeInTheDocument();
    await advance(1_000);
    expect(screen.getByText("Rice (400g tin)")).toBeInTheDocument();
    expect(screen.getByText("2 waiting")).toBeInTheDocument();
    backend.submissions = backend.submissions.filter(
      (s) => s.items.name !== "Beans",
    );
    await advance(10_000);
    expect(screen.queryByText("Beans (400g tin)")).not.toBeInTheDocument();
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
  });

  it("never overlaps: a slow answer holds the next refresh back", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    const gate = GATE();
    let started = 0;
    backend.override = (call) => {
      if (!call.url.includes("purchase_submissions?")) return undefined;
      started += 1;
      return gate.open.then(() => undefined as never);
    };
    // A refresh starts and is slow (but under the server's own 10 s limit)
    await advance(10_000);
    expect(started).toBe(1);
    await advance(6_000);
    expect(started).toBe(1);
    gate.release();
    await settle();
    // The next one starts 10 s after this one finished, not before
    await advance(9_000);
    expect(started).toBe(1);
    await advance(1_000);
    expect(started).toBe(2);
  });

  it("shows a flag added for a row on screen within the interval", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    const row = sub("Tomato Paste", {
      mode: "makola",
      total_paid: 100,
      photo_path: "b/s.jpg",
    });
    load([row]);
    render(<ApprovalsView />);
    await settle();
    expect(screen.queryByText(/Suspect photo/)).not.toBeInTheDocument();
    backend.flags.push(
      flag({
        type: "photo_suspect",
        reference_type: "submission",
        reference_id: row.id,
        details: { reasons: ["duplicate_hash"] },
      }),
    );
    await advance(10_000);
    expect(
      screen.getByText("Suspect photo: same photo as an earlier submission"),
    ).toBeInTheDocument();
  });

  it("shows `Updated HH:mm:ss` in local time; a failed refresh keeps the list with the last success time, cleared by the next", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    // 01:05:09 UTC is 14:05:09 in the pinned zone
    vi.setSystemTime(new Date("2026-11-17T01:05:09Z"));
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    expect(screen.getByText("Updated 14:05:09")).toBeInTheDocument();
    let failing = true;
    backend.override = (call) =>
      failing && call.url.includes("purchase_submissions?")
        ? { status: 500, body: {} }
        : undefined;
    await advance(10_000);
    expect(
      screen.getByText("Could not refresh. Showing the list from 14:05:09."),
    ).toBeInTheDocument();
    expect(screen.getByText("Beans (400g tin)")).toBeInTheDocument();
    failing = false;
    await advance(10_000);
    expect(screen.queryByText(/Could not refresh/)).not.toBeInTheDocument();
    expect(screen.getByText("Updated 14:05:29")).toBeInTheDocument();
  });

  it("a failed flags request keeps the previous list and shows the refresh message", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    backend.submissions.push(sub("Rice"));
    backend.override = (call) =>
      call.url.includes("/rest/v1/flags")
        ? { status: 500, body: {} }
        : undefined;
    await advance(10_000);
    expect(screen.getByText(/^Could not refresh/)).toBeInTheDocument();
    expect(screen.queryByText("Rice (400g tin)")).not.toBeInTheDocument();
    expect(screen.getByText("Beans (400g tin)")).toBeInTheDocument();
  });

  it("stops while the tab is hidden and refreshes at once when it is visible again", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    const reads = () =>
      backend.restPaths().filter((p) => p.startsWith("purchase_submissions"))
        .length;
    expect(reads()).toBe(1);
    setTabVisible(false);
    await advance(60_000);
    expect(reads()).toBe(1);
    backend.submissions.push(sub("Rice"));
    setTabVisible(true);
    await settle();
    expect(reads()).toBe(2);
    expect(screen.getByText("Rice (400g tin)")).toBeInTheDocument();
  });
});

describe("H. session, access and privacy", () => {
  it("a session that ends during a refresh shows the message with a link and keeps what was typed", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    load([sub("Beans")]);
    render(<ApprovalsView />);
    await settle();
    type(priceField(cardOf("Beans (400g tin)")), "12.5");
    backend.override = (call) =>
      call.url.includes("purchase_submissions?")
        ? { status: 401, body: { code: "PGRST303" } }
        : undefined;
    await advance(10_000);
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(priceField(cardOf("Beans (400g tin)")).value).toBe("12.5");
    // No more requests once the session is over
    const before = backend.restPaths().length;
    await advance(60_000);
    expect(backend.restPaths().length).toBe(before);
  });

  it("a session that ends during an action shows the message and keeps the row and the price", async () => {
    await open([sub("Beans")]);
    const card = cardOf("Beans (400g tin)");
    type(priceField(card), "12.5");
    backend.override = (call) =>
      call.url.includes("rpc/approve_submission")
        ? { status: 401, body: { code: "PGRST303" } }
        : undefined;
    fireEvent.click(inCard(card).getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(priceField(card).value).toBe("12.5");
    expect(inCard(card).getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("a guard that stops the request (signed out) shows the same message, not a blank page", async () => {
    load([sub("Beans")]);
    store.cookies.clear();
    render(<ApprovalsView />);
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    // No data request was made for a visitor without a session
    expect(backend.restPaths()).toEqual([]);
  });

  it("every control has a label and a role, the warnings and errors are alerts", async () => {
    await open([sub("Beans", { unit_cost: 1250 })]);
    const card = cardOf("Beans (400g tin)");
    expect(
      inCard(card).getByLabelText("Selling price (GHS)"),
    ).toBeInTheDocument();
    type(priceField(card), "1");
    expect(inCard(card).getByRole("alert")).toHaveTextContent(/^Warning/);
    fireEvent.click(inCard(card).getByRole("button", { name: "Reject" }));
    expect(
      inCard(card).getByLabelText("Reason for rejecting"),
    ).toBeInTheDocument();
    for (const b of inCard(card).getAllByRole("button"))
      expect(b.tagName).toBe("BUTTON");
  });

  it("logs nothing sensitive through a whole flow: no token, URL, price, reason or buyer id", async () => {
    const out = await captureConsole(async () => {
      await open([
        sub("Tomato Paste", {
          mode: "makola",
          total_paid: 15000,
          photo_path: "3f9a1c2e-1111-4222-8333-444455556666/s.jpg",
        }),
        sub("Beans"),
      ]);
      const img = await screen.findByAltText("Photo for Tomato Paste");
      fireEvent.error(img);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByAltText("Photo for Tomato Paste");
      const beans = cardOf("Beans (400g tin)");
      type(priceField(beans), "98.76");
      backend.override = (call) =>
        call.url.includes("rpc/approve_submission")
          ? { status: 500, body: { code: "55000", message: "secret-detail" } }
          : undefined;
      fireEvent.click(inCard(beans).getByRole("button", { name: "Approve" }));
      await screen.findByText("Already actioned");
      const tomato = cardOf("Tomato Paste (400g tin)");
      fireEvent.click(inCard(tomato).getByRole("button", { name: "Reject" }));
      type(
        inCard(tomato).getByLabelText("Reason for rejecting"),
        "Blurry-reason-text",
      );
      backend.override = null;
      fireEvent.click(
        inCard(tomato).getByRole("button", { name: "Confirm reject" }),
      );
      await screen.findByText("Rejected Tomato Paste");
    });
    for (const secret of [
      ADMIN_TOKEN,
      "SIGNED-TOKEN",
      "98.76",
      "9876",
      "Blurry-reason-text",
      "3f9a1c2e-1111-4222-8333-444455556666",
    ])
      expect(out).not.toContain(secret);
  });
});
