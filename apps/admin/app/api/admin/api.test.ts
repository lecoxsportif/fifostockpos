import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FlagRecordPage from "../../(dashboard)/flags/[id]/page";
import ApprovalsPage from "../../(dashboard)/approvals/page";
import FlagsPage from "../../(dashboard)/flags/page";
import ReportsPage from "../../(dashboard)/reports/page";
import ItemsPage from "../../(dashboard)/items/page";
import NewItemPage from "../../(dashboard)/items/new/page";
import EditItemPage from "../../(dashboard)/items/[id]/page";
import ShiftsPage from "../../(dashboard)/shifts/page";
import ShiftPage from "../../(dashboard)/shifts/[id]/page";
import UsersPage from "../../(dashboard)/users/page";
import NewUserPage from "../../(dashboard)/users/new/page";
import UserPage from "../../(dashboard)/users/[id]/page";
import AuditPage from "../../(dashboard)/audit/page";
import AuditEntryPage from "../../(dashboard)/audit/[id]/page";
import BatchesPage from "../../(dashboard)/items/[id]/batches/page";
import ShoppingListPage from "../../(dashboard)/stock/shopping-list/page";
import StockPage from "../../(dashboard)/stock/page";
import { signInUrl } from "../../lib/auth/safe-next";
import {
  ADMIN_TOKEN,
  flag,
  installBackend,
  newId,
  submission,
  type Backend,
} from "../../lib/test/backend";
import { TEST_ANON } from "../../lib/test/fake-supabase";
import { redirectOf, resetStore, store } from "../../lib/test/next-mocks";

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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const FLAG_ID = newId();
const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const SUBMISSION_ID = newId();

const post = (path: string, body: unknown) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** Every endpoint of the dashboard, called with a body that would be fine for an Admin. */
const ENDPOINTS: [string, () => Promise<Response>][] = [
  ["GET /api/admin/approvals", () => fetch("/api/admin/approvals")],
  [
    "POST /api/admin/approvals/action (approve)",
    () =>
      post("/api/admin/approvals/action", {
        id: SUBMISSION_ID,
        kind: "approve",
        sellingPrice: 1250,
      }),
  ],
  [
    "POST /api/admin/approvals/action (reject)",
    () =>
      post("/api/admin/approvals/action", {
        id: SUBMISSION_ID,
        kind: "reject",
        reason: "Blurry",
      }),
  ],
  [
    "POST /api/admin/photo",
    () => post("/api/admin/photo", { path: "buyer/sub.jpg" }),
  ],
  [
    "GET /api/admin/flags",
    () => fetch("/api/admin/flags?status=open&limit=20"),
  ],
  ["GET /api/admin/flags/<id>", () => fetch(`/api/admin/flags/${FLAG_ID}`)],
  ["GET /api/admin/stock/low", () => fetch("/api/admin/stock/low")],
  ["GET /api/admin/stock/shopping", () => fetch("/api/admin/stock/shopping")],
  [
    "GET /api/admin/reports",
    () => fetch("/api/admin/reports?from=2026-11-01&to=2026-11-30&period=day"),
  ],
  [
    "POST /api/admin/flags/<id>/resolve",
    () => post(`/api/admin/flags/${FLAG_ID}/resolve`, { note: "ok" }),
  ],
  ["GET /api/admin/items", () => fetch("/api/admin/items")],
  [
    "POST /api/admin/items",
    () =>
      post("/api/admin/items", {
        id: ITEM_ID,
        name: "Rice",
        unit: "bag",
        reorder_threshold: 1,
        target_stock: 2,
      }),
  ],
  [
    "GET /api/admin/items/lookup",
    () => fetch("/api/admin/items/lookup?barcode=123"),
  ],
  ["GET /api/admin/items/<id>", () => fetch(`/api/admin/items/${ITEM_ID}`)],
  [
    "PATCH /api/admin/items/<id>",
    () =>
      fetch(`/api/admin/items/${ITEM_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ active: false }),
      }),
  ],
  [
    "GET /api/admin/items/<id>/stock",
    () => fetch(`/api/admin/items/${ITEM_ID}/stock`),
  ],
  [
    "GET /api/admin/items/<id>/merge-preview",
    () => fetch(`/api/admin/items/${ITEM_ID}/merge-preview`),
  ],
  [
    "POST /api/admin/items/merge",
    () =>
      post("/api/admin/items/merge", {
        survivor_id: ITEM_ID,
        duplicate_id: SUBMISSION_ID,
      }),
  ],
  [
    "GET /api/admin/items/<id>/batches",
    () => fetch(`/api/admin/items/${ITEM_ID}/batches`),
  ],
  [
    "GET /api/admin/items/<id>/batches/oldest",
    () => fetch(`/api/admin/items/${ITEM_ID}/batches/oldest`),
  ],
  [
    "POST /api/admin/batches/adjust",
    () =>
      post("/api/admin/batches/adjust", {
        batch_id: ITEM_ID,
        quantity_change: -1,
        category: "damaged",
        reason: "dropped",
        adjustment_id: ITEM_ID,
      }),
  ],
  ["GET /api/admin/shifts", () => fetch("/api/admin/shifts")],
  ["GET /api/admin/shifts/cashiers", () => fetch("/api/admin/shifts/cashiers")],
  ["GET /api/admin/shifts/<id>", () => fetch(`/api/admin/shifts/${ITEM_ID}`)],
  [
    "GET /api/admin/shifts/<id>/sales",
    () => fetch(`/api/admin/shifts/${ITEM_ID}/sales`),
  ],
  [
    "GET /api/admin/shifts/<id>/refunds",
    () => fetch(`/api/admin/shifts/${ITEM_ID}/refunds`),
  ],
  ["GET /api/admin/users", () => fetch("/api/admin/users")],
  [
    "POST /api/admin/users (create)",
    () =>
      post("/api/admin/users", {
        action: "create",
        email: "a@x.com",
        password: "longenough",
        role: "buyer",
      }),
  ],
  ["GET /api/admin/audit", () => fetch("/api/admin/audit")],
  ["GET /api/admin/audit/<id>", () => fetch(`/api/admin/audit/${ITEM_ID}`)],
];

const dataCalls = () =>
  backend.fake.callsTo("rest").length +
  backend.fake.callsTo("sign").length +
  backend.fake.callsTo("function").length;

describe("the data endpoints: who may call them", () => {
  it.each(ENDPOINTS)(
    "%s answers 401 and makes no data request when signed out",
    async (_n, call) => {
      store.cookies.clear();
      const res = await call();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ kind: "unauthorized" });
      expect(dataCalls()).toBe(0);
    },
  );

  it.each([
    ["a Cashier", "cashier"],
    ["a Buyer", "buyer"],
    ["an inactive user (no role)", null],
  ])("%s gets 403 without data", async (_who, role) => {
    backend.fake.role = role;
    for (const [, call] of ENDPOINTS) {
      const res = await call();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ kind: "forbidden" });
    }
    expect(dataCalls()).toBe(0);
  });

  it.each(ENDPOINTS)(
    "%s answers 401 for a session that was signed out",
    async (_n, call) => {
      backend.fake.revoked.add(ADMIN_TOKEN);
      const res = await call();
      expect(res.status).toBe(401);
      expect(dataCalls()).toBe(0);
    },
  );

  it("fails closed when the access check cannot be answered", async () => {
    backend.fake.on("role", "network");
    const res = await fetch("/api/admin/approvals");
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ kind: "no_answer" });
    expect(dataCalls()).toBe(0);
  });

  it("answers an Admin, with no cache and without the token in the answer", async () => {
    backend.submissions = [submission()];
    const res = await fetch("/api/admin/approvals");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).not.toContain(ADMIN_TOKEN);
  });

  it("only ever uses the user's own token and the anon key", async () => {
    backend.submissions = [submission()];
    backend.flags = [flag()];
    for (const [, call] of ENDPOINTS) await call();
    const data = [
      ...backend.fake.callsTo("rest"),
      ...backend.fake.callsTo("sign"),
      ...backend.fake.callsTo("function"),
    ];
    expect(data.length).toBeGreaterThan(5);
    for (const c of data) {
      expect(c.headers.Authorization).toBe(`Bearer ${ADMIN_TOKEN}`);
      expect(c.headers.apikey).toBe(TEST_ANON);
    }
  });
});

describe("the pages are behind the guard", () => {
  const pages: [string, () => Promise<unknown>, string][] = [
    ["/approvals", () => ApprovalsPage(), "/approvals"],
    ["/flags", () => FlagsPage(), "/flags"],
    ["/stock", () => StockPage(), "/stock"],
    ["/stock/shopping-list", () => ShoppingListPage(), "/stock/shopping-list"],
    ["/reports", () => ReportsPage(), "/reports"],
    ["/items", () => ItemsPage(), "/items"],
    ["/shifts", () => ShiftsPage(), "/shifts"],
    ["/audit", () => AuditPage(), "/audit"],
    [
      "/audit/<id>",
      () => AuditEntryPage({ params: Promise.resolve({ id: ITEM_ID }) }),
      `/audit/${ITEM_ID}`,
    ],
    ["/users", () => UsersPage(), "/users"],
    ["/users/new", () => NewUserPage(), "/users/new"],
    [
      "/users/<id>",
      () => UserPage({ params: Promise.resolve({ id: ITEM_ID }) }),
      `/users/${ITEM_ID}`,
    ],
    [
      "/shifts/<id>",
      () => ShiftPage({ params: Promise.resolve({ id: ITEM_ID }) }),
      `/shifts/${ITEM_ID}`,
    ],
    [
      "/items/<id>/batches",
      () => BatchesPage({ params: Promise.resolve({ id: ITEM_ID }) }),
      `/items/${ITEM_ID}/batches`,
    ],
    ["/items/new", () => NewItemPage(), "/items/new"],
    [
      "/items/<id>",
      () => EditItemPage({ params: Promise.resolve({ id: ITEM_ID }) }),
      `/items/${ITEM_ID}`,
    ],
    [
      "/flags/<id>",
      () => FlagRecordPage({ params: Promise.resolve({ id: FLAG_ID }) }),
      `/flags/${FLAG_ID}`,
    ],
  ];

  it.each(pages)(
    "%s sends a signed-out visitor to sign-in",
    async (_n, page, path) => {
      store.cookies.clear();
      store.headers.set("x-fsp-path", path);
      expect(await redirectOf(page())).toBe(signInUrl(path));
      expect(dataCalls()).toBe(0);
    },
  );

  it.each(pages)(
    "%s sends a Cashier, a Buyer and an inactive user to /admin-only",
    async (_n, page) => {
      for (const role of ["cashier", "buyer", null]) {
        backend.fake.role = role;
        expect(await redirectOf(page())).toBe("/admin-only");
      }
      expect(dataCalls()).toBe(0);
    },
  );

  it.each(pages)("%s renders for an Admin", async (_n, page) => {
    expect(await page()).toBeTruthy();
  });
});

describe("what an endpoint accepts", () => {
  const action = (body: unknown) => post("/api/admin/approvals/action", body);
  const rpcCount = () =>
    backend.fake.callsTo("rest").filter((c) => c.url.includes("/rpc/")).length;

  it.each([
    ["no body", "not json"],
    ["a body that is an array", []],
    [
      "an id that is not a UUID",
      { id: "x", kind: "approve", sellingPrice: 100 },
    ],
    ["an unknown kind", { id: SUBMISSION_ID, kind: "delete" }],
    ["a price of 0", { id: SUBMISSION_ID, kind: "approve", sellingPrice: 0 }],
    [
      "a price with a fraction",
      { id: SUBMISSION_ID, kind: "approve", sellingPrice: 12.5 },
    ],
    [
      "a price as text",
      { id: SUBMISSION_ID, kind: "approve", sellingPrice: "1250" },
    ],
    [
      "a price beyond the safe integers",
      { id: SUBMISSION_ID, kind: "approve", sellingPrice: 2 ** 60 },
    ],
    ["a blank reason", { id: SUBMISSION_ID, kind: "reject", reason: "   " }],
    ["a missing reason", { id: SUBMISSION_ID, kind: "reject" }],
  ])("action: %s is refused with 22023 and sends nothing", async (_n, body) => {
    const res = await action(body);
    expect(await res.json()).toEqual({ kind: "server", code: "22023" });
    expect(rpcCount()).toBe(0);
  });

  it("action: the reason is sent trimmed and the price as an integer", async () => {
    await action({ id: SUBMISSION_ID, kind: "reject", reason: "  Blurry  " });
    await action({ id: SUBMISSION_ID, kind: "approve", sellingPrice: 1 });
    expect(backend.rpcCalls).toEqual([
      {
        name: "reject_submission",
        body: { submission_id: SUBMISSION_ID, reason: "Blurry" },
      },
      {
        name: "approve_submission",
        body: { submission_id: SUBMISSION_ID, selling_price: 1 },
      },
    ]);
  });

  it.each([
    ["no path", {}],
    ["a path with ..", { path: "a/../b.jpg" }],
    ["a path with an empty part", { path: "a//b.jpg" }],
    ["an absolute path", { path: "/a/b.jpg" }],
    ["a URL", { path: "https://evil.test/x.jpg" }],
    ["a path with a query", { path: "a/b.jpg?x=1" }],
    ["a path that is too long", { path: `a/${"b".repeat(300)}.jpg` }],
    ["a path that is not text", { path: 5 }],
  ])("photo: %s signs nothing", async (_n, body) => {
    const res = await post("/api/admin/photo", body);
    expect(await res.json()).toEqual({ kind: "server", code: "22023" });
    expect(backend.signs).toEqual([]);
  });

  it("photo: signs only in the purchase-photos bucket and answers a full URL", async () => {
    const res = await post("/api/admin/photo", {
      path: "b 1/s.jpg".replace(" ", "-"),
    });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toBe(
      "http://supabase.test/storage/v1/object/sign/purchase-photos/b-1/s.jpg?token=SIGNED-TOKEN-1",
    );
    expect(backend.fake.callsTo("sign")[0]!.url).toContain(
      "/storage/v1/object/sign/purchase-photos/b-1/s.jpg",
    );
  });

  it.each([
    ["a bad status", "status=archived&limit=20"],
    ["no status", "limit=20"],
    ["a bad type", "status=open&type=refund,x&limit=20"],
    ["no limit", "status=open"],
    ["a limit of 0", "status=open&limit=0"],
    ["a huge limit", "status=open&limit=100000"],
    ["a negative offset", "status=open&limit=20&offset=-1"],
    ["a fractional offset", "status=open&limit=20&offset=1.5"],
  ])("flags: %s is refused and reads nothing", async (_n, query) => {
    const res = await fetch(`/api/admin/flags?${query}`);
    expect(await res.json()).toEqual({ kind: "server", code: "22023" });
    expect(backend.fake.callsTo("rest")).toHaveLength(0);
  });

  it("flags: an offset past the end is an empty page, not an error", async () => {
    backend.flags = [flag()];
    const res = await fetch("/api/admin/flags?status=open&limit=20&offset=20");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rows: [] });
  });

  it("resolve: a blank note, or an id that is not a UUID, sends nothing", async () => {
    for (const [id, note] of [
      [FLAG_ID, "   "],
      [FLAG_ID, undefined],
      ["x", "ok"],
    ] as const) {
      const res = await post(`/api/admin/flags/${id}/resolve`, { note });
      expect(await res.json()).toEqual({ kind: "server", code: "22023" });
    }
    expect(rpcCount()).toBe(0);
  });

  it("flag detail: an id that is not a UUID is not found without a read", async () => {
    const res = await fetch("/api/admin/flags/not-a-uuid");
    expect(await res.json()).toEqual({ flag: null, record: null });
    expect(backend.fake.callsTo("rest")).toHaveLength(0);
  });
});

describe("how a failure of Supabase is told to the browser", () => {
  const first = () => fetch("/api/admin/approvals");

  it.each([
    [
      "401",
      { status: 401, body: { code: "PGRST303" } },
      401,
      { kind: "unauthorized", code: "PGRST303" },
    ],
    [
      "403 with a code",
      { status: 403, body: { code: "42501" } },
      403,
      { kind: "forbidden", code: "42501" },
    ],
    [
      "500 with a code",
      { status: 500, body: { code: "55000", message: "secret" } },
      502,
      { kind: "server", code: "55000" },
    ],
    ["500 without a body", { status: 500 }, 502, { kind: "server" }],
  ] as const)("%s", async (_n, answer, status, body) => {
    backend.override = (call) =>
      call.url.includes("purchase_submissions") ? answer : undefined;
    const res = await first();
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual(body);
  });

  it("no answer is 504 no_answer", async () => {
    backend.override = (call) =>
      call.url.includes("purchase_submissions") ? "network" : undefined;
    const res = await first();
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ kind: "no_answer" });
  });

  it("a body that cannot be used is bad_response", async () => {
    backend.override = (call) =>
      call.url.includes("purchase_submissions")
        ? {
            status: 200,
            headers: { "Content-Range": "0-0/1" },
            body: [{ id: 1 }],
          }
        : undefined;
    const res = await first();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ kind: "bad_response" });
  });

  it("the answer never carries the message of the database", async () => {
    backend.override = () => ({
      status: 500,
      body: {
        code: "XX000",
        message: "detail with price 12.50",
        details: "buyer 3f9a",
      },
    });
    const text = await (await first()).text();
    expect(text).not.toContain("detail");
    expect(text).not.toContain("3f9a");
  });

  it("a sign failure is a failure answer, never the URL", async () => {
    backend.override = (call) =>
      call.url.includes("/object/sign/")
        ? { status: 404, body: { statusCode: "404", error: "not_found" } }
        : undefined;
    const res = await post("/api/admin/photo", { path: "b/s.jpg" });
    expect(await res.json()).toEqual({ kind: "server", code: "404" });
  });

  it("a signed URL that is not a path is bad_response", async () => {
    backend.override = (call) =>
      call.url.includes("/object/sign/")
        ? { status: 200, body: { signedURL: "https://elsewhere.test/x" } }
        : undefined;
    const res = await post("/api/admin/photo", { path: "b/s.jpg" });
    expect(await res.json()).toEqual({ kind: "bad_response" });
  });
});
