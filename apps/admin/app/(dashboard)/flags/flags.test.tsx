import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_TOKEN,
  flag,
  installBackend,
  newId,
  type Backend,
  type RawFlag,
} from "../../lib/test/backend";
import type { Answer } from "../../lib/test/fake-supabase";
import { resetStore, store } from "../../lib/test/next-mocks";
import {
  advance,
  captureConsole,
  FAKE,
  setTabVisible,
  settle,
} from "../../lib/test/ui";
import { FlagRecordView } from "./[id]/flag-record-view";
import { FlagsView } from "./flags-view";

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

const GATE = () => {
  let release!: () => void;
  const open = new Promise<void>((resolve) => (release = resolve));
  return { open, release };
};

const RESOLVER = "9a8b7c6d-0000-4000-8000-000000000000";

const open = (over: Partial<RawFlag> = {}) => flag({ status: "open", ...over });
const resolved = (over: Partial<RawFlag> = {}) =>
  flag({
    status: "resolved",
    resolved_by: RESOLVER,
    resolved_at: "2026-11-16T15:00:00+00:00",
    resolution_note: "Checked with the cashier",
    ...over,
  });

const cardOf = (f: RawFlag) => screen.getByTestId(`flag-${f.id}`);
const listPaths = () =>
  backend.restPaths().filter((p) => p.startsWith("flags?select=id,type"));

async function openFlags(flags: RawFlag[]) {
  backend.flags = flags;
  const view = render(<FlagsView />);
  await waitFor(() =>
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument(),
  );
  return view;
}

describe("the Flags page: list and summary", () => {
  it("has the heading Flags and two views, Open selected and marked by text", async () => {
    await openFlags([]);
    expect(
      screen.getByRole("heading", { level: 1, name: "Flags" }),
    ).toBeInTheDocument();
    const open = screen.getByRole("tab", { name: "Open" });
    const history = screen.getByRole("tab", { name: "History" });
    expect(open).toHaveAttribute("aria-selected", "true");
    expect(open).toHaveAttribute("aria-current", "true");
    expect(open.textContent).toContain("✓");
    expect(history).toHaveAttribute("aria-selected", "false");
    expect(history.textContent).not.toContain("✓");
  });

  it("asks for the open flags, newest first, 20 at a time, as the phone does", async () => {
    await openFlags([open()]);
    expect(listPaths()[0]).toBe(
      "flags?select=id,type,reference_type,reference_id,details,status,resolved_by,resolved_at,resolution_note,created_at&status=eq.open&order=created_at.desc,id.desc&limit=20&offset=0",
    );
    const [call] = backend.fake.callsTo("rest");
    expect(call.headers.Authorization).toBe(`Bearer ${ADMIN_TOKEN}`);
  });

  it("lists newest first with the type label, time, summary and a View record link", async () => {
    const older = open({
      type: "oversell",
      details: { missing_quantity: 3 },
      created_at: "2026-11-16T10:00:00+00:00",
    });
    const newer = open({
      type: "price_variance",
      details: {
        charged_unit_price: 1200,
        allocations: [{ unit_price_expected: 1000 }],
      },
      created_at: "2026-11-16T14:05:00+00:00",
    });
    await openFlags([older, newer]);
    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toBe(cardOf(newer));
    const c = within(cardOf(newer));
    expect(
      c.getByRole("heading", { name: "Price variance" }),
    ).toBeInTheDocument();
    expect(c.getByText("Raised 17 Nov 2026, 03:05")).toBeInTheDocument();
    expect(
      c.getByText("Charged GHS 12.00, batch price GHS 10.00"),
    ).toBeInTheDocument();
    expect(c.getByRole("link", { name: "View record" })).toHaveAttribute(
      "href",
      `/flags/${newer.id}`,
    );
    expect(
      within(cardOf(older)).getByText("Sold 3 more than in stock"),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "refund",
      { quantity: 2, refund_method: "cash", unreturned_quantity: 1 },
      "Refunded 2 by cash, 1 not returned to stock",
      "Refund",
    ],
    [
      "cash_variance",
      { expected_cash: 10000, counted_cash: 9500, cash_variance: -500 },
      "Expected GHS 100.00, counted GHS 95.00, variance GHS 5.00 short",
      "Cash variance",
    ],
    [
      "photo_suspect",
      { reasons: ["duplicate_hash"] },
      "Same photo as an earlier submission",
      "Photo suspect",
    ],
    [
      "photo_suspect",
      { reasons: ["time_gap"], gap_seconds: -60 },
      "Photo time is in the future",
      "Photo suspect",
    ],
  ])("summarises %s", async (type, details, summary, label) => {
    const f = open({ type, details });
    await openFlags([f]);
    expect(within(cardOf(f)).getByText(summary)).toBeInTheDocument();
    expect(
      within(cardOf(f)).getByRole("heading", { name: label }),
    ).toBeInTheDocument();
  });

  it("a flag with missing or malformed details still shows its row and the page does not crash", async () => {
    const rows = [
      open({ type: "refund", details: null }),
      open({ type: "oversell", details: "nope" }),
      open({ type: "photo_suspect", details: { reasons: ["brand_new"] } }),
      open({ type: "cash_variance", details: {} }),
      open({ type: "something_new", details: { a: 1 } }),
    ];
    await openFlags(rows);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(
      within(cardOf(rows[0]!)).getByText("Details unavailable"),
    ).toBeInTheDocument();
    expect(
      within(cardOf(rows[2]!)).getByText("Details unavailable"),
    ).toBeInTheDocument();
    // A type the page does not know is shown as the server wrote it
    expect(
      within(cardOf(rows[4]!)).getByRole("heading", { name: "something_new" }),
    ).toBeInTheDocument();
  });

  it("an empty Open view says `No open flags`", async () => {
    await openFlags([]);
    expect(screen.getByText("No open flags")).toBeInTheDocument();
  });

  it("shows Loading... first and an error with Try again when the first load fails", async () => {
    const gate = GATE();
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/flags")
        ? gate.open.then((): Answer => ({ status: 500, body: {} }))
        : undefined;
    render(<FlagsView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    gate.release();
    expect(await screen.findByText("Could not load flags")).toBeInTheDocument();
    backend.flags = [open()];
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("article")).toHaveLength(1);
  });
});

describe("the Flags page: filter and history", () => {
  it("marks the selected type, applies it to both views and asks the server for it", async () => {
    const refund = open({
      type: "refund",
      details: { quantity: 1, refund_method: "cash" },
    });
    const oversell = open({ type: "oversell" });
    await openFlags([refund, oversell]);
    const all = screen.getByRole("button", { name: "All" });
    expect(all).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Refund" }));
    expect(screen.getByRole("button", { name: "Refund" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(all).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(screen.getByTestId(`flag-${refund.id}`)).toBeInTheDocument();
    expect(listPaths().at(-1)).toContain("&status=eq.open&type=eq.refund&");
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    await screen.findByText("No resolved flags of this type");
    expect(listPaths().at(-1)).toContain("&status=eq.resolved&type=eq.refund&");
    expect(screen.getByRole("button", { name: "Refund" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("offers All and the five types", async () => {
    await openFlags([]);
    const group = screen.getByRole("group", { name: "Type" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => b.textContent?.replace("✓ ", "")),
    ).toEqual([
      "All",
      "Refund",
      "Price variance",
      "Cash variance",
      "Oversell",
      "Photo suspect",
    ]);
  });

  it("empty messages: filtered and not, Open and History", async () => {
    await openFlags([]);
    expect(screen.getByText("No open flags")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Oversell" }));
    expect(
      await screen.findByText("No open flags of this type"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(
      await screen.findByText("No resolved flags of this type"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(
      await screen.findByText("No resolved flags yet"),
    ).toBeInTheDocument();
  });

  it("History lists resolved flags newest resolved first with who, when and the full note, and no Resolve", async () => {
    const note = "Checked with the cashier and the sale line. "
      .repeat(6)
      .trim();
    const a = resolved({
      resolved_at: "2026-11-16T09:00:00+00:00",
      created_at: "2026-11-17T09:00:00+00:00",
      resolution_note: "older",
    });
    const b = resolved({
      resolved_at: "2026-11-16T15:00:00+00:00",
      created_at: "2026-11-10T09:00:00+00:00",
      resolution_note: note,
    });
    await openFlags([a, b, open()]);
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    const cards = screen.getAllByRole("article");
    expect(cards[0]).toBe(cardOf(b));
    const c = within(cardOf(b));
    expect(c.getByText("Resolved by Admin 9a8b7c6d")).toBeInTheDocument();
    expect(c.getByText("Resolved 17 Nov 2026, 04:00")).toBeInTheDocument();
    expect(c.getByText(`Note: ${note}`)).toBeInTheDocument();
    expect(c.getByText("Status: Resolved")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Resolve" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Edit|Delete|Reopen/ }),
    ).not.toBeInTheDocument();
    expect(listPaths().at(-1)).toContain(
      "&status=eq.resolved&order=resolved_at.desc,id.desc&limit=20&offset=0",
    );
  });
});

describe("the Flags page: Load more", () => {
  const many = (n: number, startDay = 1) =>
    Array.from({ length: n }, (_, i) =>
      open({
        created_at: new Date(
          Date.UTC(2026, 10, startDay, 0, 0, 0) + i * 60_000,
        ).toISOString(),
      }),
    );

  it("loads 20 rows with Load more while a full page came back, then the rest without duplicates", async () => {
    await openFlags(many(25));
    expect(screen.getAllByRole("article")).toHaveLength(20);
    const more = screen.getByRole("button", { name: "Load more" });
    fireEvent.click(more);
    await waitFor(() =>
      expect(screen.getAllByRole("article")).toHaveLength(25),
    );
    expect(listPaths().at(-1)).toContain("limit=20&offset=20");
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
    const ids = screen.getAllByRole("article").map((a) => a.dataset.testid);
    expect(new Set(ids).size).toBe(25);
  });

  it("a flag already on screen is never shown twice when a page is added", async () => {
    const rows = many(40);
    await openFlags(rows);
    const first = backend.flags
      .filter((f) => f.status === "open")
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0]!;
    // The next page repeats the newest flag, as when a flag was raised in between
    backend.override = (call) => {
      if (!call.url.includes("offset=20")) return undefined;
      return {
        status: 200,
        body: [
          first,
          ...backend.flags
            .filter((f) => f.id !== first.id)
            .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
            .slice(19, 38),
        ],
      };
    };
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() =>
      expect(screen.getAllByRole("article").length).toBeGreaterThan(20),
    );
    const ids = screen.getAllByRole("article").map((a) => a.dataset.testid);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("shows no Load more for a short page", async () => {
    await openFlags(many(3));
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
  });

  it("two clicks on Load more send one request; a failure says so and keeps the list", async () => {
    await openFlags(many(25));
    backend.override = (call) =>
      call.url.includes("offset=20") ? { status: 500, body: {} } : undefined;
    const more = screen.getByRole("button", { name: "Load more" });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(
      await screen.findByText("Could not load more flags"),
    ).toBeInTheDocument();
    expect(listPaths().filter((p) => p.includes("offset=20"))).toHaveLength(1);
    expect(screen.getAllByRole("article")).toHaveLength(20);
  });
});

describe("the Flags page: Resolve", () => {
  async function withOne(over: Partial<RawFlag> = {}) {
    const f = open(over);
    await openFlags([f]);
    return f;
  }
  const note = () =>
    screen.getByLabelText("Resolution note") as HTMLTextAreaElement;
  const write = (text: string) =>
    fireEvent.change(note(), { target: { value: text } });

  it("opens a note field, with Confirm disabled and a hint while the note is empty or only spaces", async () => {
    await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    expect(note()).toHaveAttribute("maxlength", "500");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(
      screen.getByText("Enter a note to resolve this flag"),
    ).toBeInTheDocument();
    write("   ");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    write("Checked");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    expect(
      screen.queryByText("Enter a note to resolve this flag"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Resolution note")).not.toBeInTheDocument();
  });

  it("sends the note as typed, confirms, and the flag moves to the top of History with its note", async () => {
    const f = await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("  Checked with the cashier  ");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    const message = await screen.findByText("Flag resolved");
    expect(message.closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(backend.rpcCalls).toEqual([
      {
        name: "resolve_flag",
        body: { flag_id: f.id, note: "  Checked with the cashier  " },
      },
    ]);
    await waitFor(() =>
      expect(screen.getByText("No open flags")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    const card = await screen.findByTestId(`flag-${f.id}`);
    // Stored exactly as typed, spaces included
    expect(backend.flags[0]!.resolution_note).toBe(
      "  Checked with the cashier  ",
    );
    expect(card.textContent).toContain("Note:   Checked with the cashier  ");
    expect(
      within(card).queryByRole("button", { name: "Resolve" }),
    ).not.toBeInTheDocument();
  });

  it("shows a busy state while it runs, and two clicks on Confirm send one request", async () => {
    await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    const gate = GATE();
    backend.override = (call) =>
      call.url.includes("rpc/resolve_flag")
        ? gate.open.then(() => undefined)
        : undefined;
    const confirm = screen.getByRole("button", { name: "Confirm" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const busy = await screen.findByRole("button", { name: "Resolving..." });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    gate.release();
    await screen.findByText("Flag resolved");
    expect(
      backend.fake
        .callsTo("rest")
        .filter((c) => c.url.includes("rpc/resolve_flag")),
    ).toHaveLength(1);
  });

  it("55000: says another admin resolved it, and the flag is in History", async () => {
    const f = await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) => {
      if (!call.url.includes("rpc/resolve_flag")) return undefined;
      // Someone else resolved it first
      f.status = "resolved";
      f.resolved_by = RESOLVER;
      f.resolved_at = "2026-11-16T15:00:00+00:00";
      f.resolution_note = "By someone else";
      return { status: 500, body: { code: "55000" } };
    };
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("Another admin already resolved this flag"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("No open flags")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(
      await within(await screen.findByTestId(`flag-${f.id}`)).findByText(
        "Note: By someone else",
      ),
    ).toBeInTheDocument();
  });

  it("P0002: says the flag no longer exists and the list refreshes", async () => {
    const f = await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) => {
      if (!call.url.includes("rpc/resolve_flag")) return undefined;
      backend.flags = backend.flags.filter((x) => x.id !== f.id);
      return { status: 500, body: { code: "P0002" } };
    };
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("This flag no longer exists"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("No open flags")).toBeInTheDocument(),
    );
  });

  it("22023: asks for a note under the field and keeps the form", async () => {
    await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) =>
      call.url.includes("rpc/resolve_flag")
        ? { status: 400, body: { code: "22023" } }
        : undefined;
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A note is required",
    );
    expect(note().value).toBe("Checked");
  });

  it("42501: says access is gone and offers no retry", async () => {
    await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) =>
      call.url.includes("rpc/resolve_flag")
        ? { status: 403, body: { code: "42501" } }
        : undefined;
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("You no longer have access to resolve flags"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Resolve" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Confirm" }),
    ).not.toBeInTheDocument();
  });

  it("no answer: shows a message, keeps the note and leaves the flag open", async () => {
    const f = await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) =>
      call.url.includes("rpc/resolve_flag") ? "network" : undefined;
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("No answer from the server. Try again."),
    ).toBeInTheDocument();
    expect(note().value).toBe("Checked");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    expect(within(cardOf(f)).getByText("Status: Open")).toBeInTheDocument();
  });

  it("session ended: shows the sign-in message and keeps the note", async () => {
    await withOne();
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    write("Checked");
    backend.override = (call) =>
      call.url.includes("rpc/resolve_flag")
        ? { status: 401, body: { code: "PGRST303" } }
        : undefined;
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in",
    );
    expect(note().value).toBe("Checked");
  });
});

describe("the Flags page: freshness", () => {
  it("shows a new flag within 10 s, drops a resolved one, and shows when it was updated", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    vi.setSystemTime(new Date("2026-11-17T01:05:09Z"));
    const a = open();
    backend.flags = [a];
    render(<FlagsView />);
    await settle();
    expect(screen.getByText("Updated 14:05:09")).toBeInTheDocument();
    const b = open({ created_at: "2026-11-16T20:00:00+00:00" });
    backend.flags.push(b);
    await advance(9_000);
    expect(screen.queryByTestId(`flag-${b.id}`)).not.toBeInTheDocument();
    await advance(1_000);
    expect(screen.getByTestId(`flag-${b.id}`)).toBeInTheDocument();
    a.status = "resolved";
    a.resolved_at = "2026-11-17T01:06:00+00:00";
    a.resolved_by = RESOLVER;
    a.resolution_note = "elsewhere";
    await advance(10_000);
    expect(screen.queryByTestId(`flag-${a.id}`)).not.toBeInTheDocument();
    expect(screen.getByText("Updated 14:05:29")).toBeInTheDocument();
  });

  it("keeps the list and says so when a refresh fails, cleared by the next one", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    vi.setSystemTime(new Date("2026-11-17T01:05:09Z"));
    backend.flags = [open()];
    render(<FlagsView />);
    await settle();
    let failing = true;
    backend.override = (call) =>
      failing && call.url.includes("/rest/v1/flags")
        ? { status: 500, body: {} }
        : undefined;
    await advance(10_000);
    expect(
      screen.getByText("Could not refresh. Showing the list from 14:05:09."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    failing = false;
    await advance(10_000);
    expect(screen.queryByText(/Could not refresh/)).not.toBeInTheDocument();
  });

  it("never overlaps, and stops while the tab is hidden and refreshes at once when it is back", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    backend.flags = [open()];
    render(<FlagsView />);
    await settle();
    expect(listPaths()).toHaveLength(1);
    setTabVisible(false);
    await advance(60_000);
    expect(listPaths()).toHaveLength(1);
    const added = open({ created_at: "2026-11-16T21:00:00+00:00" });
    backend.flags.push(added);
    setTabVisible(true);
    await settle();
    expect(listPaths()).toHaveLength(2);
    expect(screen.getByTestId(`flag-${added.id}`)).toBeInTheDocument();
    const gate = GATE();
    let started = 0;
    backend.override = (call) => {
      if (!call.url.includes("/rest/v1/flags")) return undefined;
      started += 1;
      return gate.open.then(() => undefined);
    };
    await advance(10_000);
    expect(started).toBe(1);
    await advance(6_000);
    expect(started).toBe(1);
    gate.release();
    await settle();
    await advance(10_000);
    expect(started).toBe(2);
  });

  it("a session that ends during a refresh shows the sign-in message and stops asking", async () => {
    vi.useFakeTimers({ toFake: [...FAKE] });
    backend.flags = [open()];
    render(<FlagsView />);
    await settle();
    backend.override = (call) =>
      call.url.includes("/rest/v1/flags")
        ? { status: 401, body: { code: "PGRST303" } }
        : undefined;
    await advance(10_000);
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    const before = backend.restPaths().length;
    await advance(60_000);
    expect(backend.restPaths().length).toBe(before);
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("a visitor without a session gets the sign-in message and no data request is made", async () => {
    store.cookies.clear();
    render(<FlagsView />);
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(backend.restPaths()).toEqual([]);
  });

  it("logs nothing sensitive through a whole flow", async () => {
    const out = await captureConsole(async () => {
      const f = open({
        type: "photo_suspect",
        details: { reasons: ["duplicate_hash"] },
      });
      await openFlags([f]);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      fireEvent.change(screen.getByLabelText("Resolution note"), {
        target: { value: "secret-note-text" },
      });
      backend.override = (call) =>
        call.url.includes("rpc/resolve_flag")
          ? { status: 500, body: { code: "55000" } }
          : undefined;
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
      await screen.findByText("Another admin already resolved this flag");
    });
    expect(out).not.toContain(ADMIN_TOKEN);
    expect(out).not.toContain("secret-note-text");
  });
});

describe("the flag record page", () => {
  const saleLine = (over: Record<string, unknown> = {}) => ({
    id: "sl",
    quantity: 3,
    charged_unit_price: 1200,
    items: { name: "Tomato Paste" },
    sales: { device_time: "2026-11-16T14:05:00+00:00" },
    ...over,
  });
  async function show(f: RawFlag, record?: unknown, table?: string) {
    backend.flags = [f];
    if (record !== undefined)
      backend.records.set(`${table}:${f.reference_id}`, record);
    const view = render(<FlagRecordView id={f.id} />);
    await waitFor(() =>
      expect(screen.queryByText("Loading...")).not.toBeInTheDocument(),
    );
    return view;
  }

  it("price_variance and oversell: the heading is the type, with the summary and the sale line", async () => {
    const f = open({
      type: "price_variance",
      details: {
        charged_unit_price: 1200,
        allocations: [{ unit_price_expected: 1000 }],
      },
    });
    await show(f, saleLine(), "sale_lines");
    expect(
      screen.getByRole("heading", { level: 1, name: "Price variance" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Charged GHS 12.00, batch price GHS 10.00"),
    ).toBeInTheDocument();
    const record = within(screen.getByTestId("flag-record"));
    expect(record.getByText("Item: Tomato Paste")).toBeInTheDocument();
    expect(record.getByText("Quantity: 3")).toBeInTheDocument();
    expect(
      record.getByText("Charged unit price: GHS 12.00"),
    ).toBeInTheDocument();
    expect(record.getByText("Sold: 17 Nov 2026, 03:05")).toBeInTheDocument();
    expect(backend.restPaths().at(-1)).toBe(
      `sale_lines?select=id,quantity,charged_unit_price,items(name),sales(device_time)&id=eq.${f.reference_id}`,
    );
  });

  it("oversell shows the sale line too", async () => {
    const f = open({ type: "oversell" });
    await show(f, saleLine({ quantity: 5 }), "sale_lines");
    expect(
      within(screen.getByTestId("flag-record")).getByText("Quantity: 5"),
    ).toBeInTheDocument();
  });

  it("refund: the refund and its sale line", async () => {
    const f = open({
      type: "refund",
      details: { quantity: 2, refund_method: "mobile_money" },
    });
    await show(
      f,
      {
        id: "r",
        quantity: 2,
        refund_method: "mobile_money",
        reason: "Damaged",
        sale_lines: saleLine(),
      },
      "refunds",
    );
    const record = within(screen.getByTestId("flag-record"));
    expect(record.getByText("Item: Tomato Paste")).toBeInTheDocument();
    expect(record.getByText("Quantity refunded: 2")).toBeInTheDocument();
    expect(record.getByText("Refund method: mobile money")).toBeInTheDocument();
    expect(record.getByText("Reason: Damaged")).toBeInTheDocument();
    expect(
      record.getByRole("heading", { name: "Sale line" }),
    ).toBeInTheDocument();
    expect(
      record.getByText("Charged unit price: GHS 12.00"),
    ).toBeInTheDocument();
  });

  it("cash_variance: the shift", async () => {
    const f = open({ type: "cash_variance", details: { cash_variance: -500 } });
    await show(
      f,
      {
        id: "s",
        opened_at: "2026-11-16T08:00:00+00:00",
        closed_at: "2026-11-16T16:00:00+00:00",
        expected_cash: 10000,
        counted_cash: 9500,
        cash_variance: -500,
        card_total: 2500,
        mobile_money_total: 4000,
      },
      "shifts",
    );
    const record = within(screen.getByTestId("flag-record"));
    expect(record.getByText("Opened: 16 Nov 2026, 21:00")).toBeInTheDocument();
    expect(record.getByText("Closed: 17 Nov 2026, 05:00")).toBeInTheDocument();
    expect(record.getByText("Expected cash: GHS 100.00")).toBeInTheDocument();
    expect(record.getByText("Counted cash: GHS 95.00")).toBeInTheDocument();
    expect(record.getByText("Variance: GHS 5.00 short")).toBeInTheDocument();
    expect(record.getByText("Card total: GHS 25.00")).toBeInTheDocument();
    expect(
      record.getByText("Mobile money total: GHS 40.00"),
    ).toBeInTheDocument();
  });

  it("photo_suspect: the submission and its photo, large, with the photo states and the full-size view", async () => {
    const f = open({
      type: "photo_suspect",
      details: { reasons: ["duplicate_hash"] },
    });
    await show(
      f,
      {
        id: "p",
        quantity: 12,
        unit_cost: 1250,
        status: "pending",
        photo_path: "3f9a1c2e/sub-1.jpg",
        items: { name: "Tomato Paste" },
      },
      "purchase_submissions",
    );
    const record = within(screen.getByTestId("flag-record"));
    expect(record.getByText("Item: Tomato Paste")).toBeInTheDocument();
    expect(record.getByText("Unit cost: GHS 12.50")).toBeInTheDocument();
    expect(record.getByText("Status: pending")).toBeInTheDocument();
    const img = await screen.findByAltText("Photo for Tomato Paste");
    expect(backend.signs).toEqual(["purchase-photos/3f9a1c2e/sub-1.jpg"]);
    expect(screen.getByTestId("flag-record").textContent).not.toContain(
      "SIGNED-TOKEN",
    );
    fireEvent.error(img);
    expect(screen.getByText("Photo could not be loaded")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByAltText("Photo for Tomato Paste");
    expect(backend.signs).toHaveLength(2);
    const button = screen.getByRole("button", {
      name: "Photo for Tomato Paste",
    });
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("a record that cannot be found says so, with a link back and the flag summary still shown", async () => {
    const f = open({ type: "oversell", details: { missing_quantity: 3 } });
    await show(f);
    expect(
      screen.getByText("This record could not be found"),
    ).toBeInTheDocument();
    expect(screen.getByText("Sold 3 more than in stock")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to flags" })).toHaveAttribute(
      "href",
      "/flags",
    );
  });

  it("an unknown flag id says so, with a link back", async () => {
    backend.flags = [];
    render(<FlagRecordView id={newId()} />);
    expect(
      await screen.findByText("This flag could not be found"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to flags" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Flag" }),
    ).toBeInTheDocument();
  });

  it("an id that is not a UUID is not found and never reaches the database", async () => {
    render(<FlagRecordView id="not-a-uuid" />);
    expect(
      await screen.findByText("This flag could not be found"),
    ).toBeInTheDocument();
    expect(backend.restPaths()).toEqual([]);
  });

  it("a failed read of the record shows Could not load the record with Retry, keeping the flag", async () => {
    const f = open({ type: "oversell", details: { missing_quantity: 3 } });
    backend.flags = [f];
    backend.records.set(`sale_lines:${f.reference_id}`, saleLine());
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/sale_lines")
        ? { status: 500, body: {} }
        : undefined;
    render(<FlagRecordView id={f.id} />);
    expect(
      await screen.findByText("Could not load the record"),
    ).toBeInTheDocument();
    expect(screen.getByText("Sold 3 more than in stock")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Item: Tomato Paste")).toBeInTheDocument();
  });

  it("a failed read of the flag shows the same message with Retry", async () => {
    let fail = true;
    const f = open();
    backend.flags = [f];
    backend.override = (call) =>
      fail && call.url.includes("/rest/v1/flags")
        ? { status: 500, body: {} }
        : undefined;
    render(<FlagRecordView id={f.id} />);
    expect(
      await screen.findByText("Could not load the record"),
    ).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Oversell" }),
    ).toBeInTheDocument();
  });

  it("Resolve works on the record page and the resolution is shown after", async () => {
    const f = open({ type: "oversell", details: { missing_quantity: 3 } });
    await show(f, saleLine(), "sale_lines");
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    fireEvent.change(screen.getByLabelText("Resolution note"), {
      target: { value: "Fixed the count" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Flag resolved")).toBeInTheDocument();
    expect(await screen.findByText("Status: Resolved")).toBeInTheDocument();
    expect(screen.getByText("Note: Fixed the count")).toBeInTheDocument();
    expect(screen.getByText("Resolved by Admin 9a8b7c6d")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Resolve" }),
    ).not.toBeInTheDocument();
    expect(backend.rpcCalls[0]).toEqual({
      name: "resolve_flag",
      body: { flag_id: f.id, note: "Fixed the count" },
    });
  });

  it("a resolved flag shows its resolution and no Resolve button", async () => {
    const f = resolved({ type: "oversell", details: { missing_quantity: 3 } });
    await show(f, saleLine(), "sale_lines");
    expect(
      screen.getByText("Note: Checked with the cashier"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Resolve" }),
    ).not.toBeInTheDocument();
  });

  it("a session that ended shows the sign-in message", async () => {
    store.cookies.clear();
    render(<FlagRecordView id={newId()} />);
    expect(
      await screen.findByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(backend.restPaths()).toEqual([]);
  });
});
