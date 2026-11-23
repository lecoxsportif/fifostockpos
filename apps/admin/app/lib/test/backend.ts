import { vi } from "vitest";
import { ACCESS_COOKIE } from "../auth/constants";
import {
  accessTokenExpiringIn,
  installFakeSupabase,
  stubSupabaseEnv,
  type Answer,
  type Call,
  type FakeSupabase,
} from "./fake-supabase";
import { store } from "./next-mocks";
import { POST as actionRoute } from "../../api/admin/approvals/action/route";
import { GET as approvalsRoute } from "../../api/admin/approvals/route";
import { GET as flagRoute } from "../../api/admin/flags/[id]/route";
import { POST as resolveRoute } from "../../api/admin/flags/[id]/resolve/route";
import { GET as flagsRoute } from "../../api/admin/flags/route";
import { POST as photoRoute } from "../../api/admin/photo/route";

// A mocked Supabase for the dashboard pages: a small stateful PostgREST and Storage on top of
// the fake of `fake-supabase.ts`, and the app's own `/api/admin/...` route handlers in front of it.
// The pages call `fetch("/api/admin/...")`; the route handlers run for real (the real guard,
// `requireAdmin()`, included) and call the fake Supabase with `fetch`. No network.

export const ADMIN_TOKEN = accessTokenExpiringIn(3600, "admin-1");

export interface RawSubmission {
  id: string;
  mode: "melchior" | "makola";
  quantity: number;
  unit_cost: number;
  total_paid: number | null;
  photo_path: string | null;
  buyer_id: string;
  captured_at: string;
  created_at: string;
  gps_latitude: number | null;
  gps_longitude: number | null;
  status?: string;
  items: {
    id: string;
    name: string;
    unit: string;
    barcode: string | null;
    created_by: string | null;
    creator: { role: string } | null;
    inventory_batches: { count: number }[];
  };
}

export interface RawFlag {
  id: string;
  type: string;
  reference_type: string;
  reference_id: string;
  details: unknown;
  status: "open" | "resolved";
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
}

let counter = 0;
const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
export const newId = () => uuid(++counter);

export function submission(over: Partial<RawSubmission> = {}): RawSubmission {
  const id = over.id ?? newId();
  return {
    id,
    mode: "melchior",
    quantity: 12,
    unit_cost: 1250,
    total_paid: null,
    photo_path: null,
    buyer_id: "3f9a1c2e-1111-4222-8333-444455556666",
    captured_at: "2026-11-16T13:58:00+00:00",
    created_at: "2026-11-16T14:05:00+00:00",
    gps_latitude: 5.6037,
    gps_longitude: -0.187,
    items: {
      id: newId(),
      name: "Tomato Paste",
      unit: "400g tin",
      barcode: "5449000000996",
      created_by: null,
      creator: null,
      inventory_batches: [{ count: 1 }],
    },
    ...over,
  };
}

export function flag(over: Partial<RawFlag> = {}): RawFlag {
  return {
    id: newId(),
    type: "oversell",
    reference_type: "sale_line",
    reference_id: newId(),
    details: { missing_quantity: 3 },
    status: "open",
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
    created_at: "2026-11-16T14:05:00+00:00",
    ...over,
  };
}

export interface Backend {
  fake: FakeSupabase;
  /** Pending submissions, in any order: the fake sorts them like the request asks */
  submissions: RawSubmission[];
  flags: RawFlag[];
  /** The record each flag points at, by `<table>:<id>`, as PostgREST would answer it */
  records: Map<string, unknown>;
  /** Rows of the requests the fake answered, newest last */
  rpcCalls: { name: string; body: Record<string, unknown> }[];
  /** URLs signed, one per request */
  signs: string[];
  /** The raw Supabase requests made so far (path and query after `/rest/v1/`) */
  restPaths(): string[];
  /** Runs before the built-in answers; return undefined to fall through */
  override:
    ((call: Call) => Answer | Promise<Answer | undefined> | undefined) | null;
  /** The calls to the app's own endpoints, as `METHOD path` */
  apiCalls: string[];
}

function parseRange(params: URLSearchParams) {
  return {
    limit: Number(params.get("limit") ?? "1000"),
    offset: Number(params.get("offset") ?? "0"),
  };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function installBackend(): Backend {
  stubSupabaseEnv();
  const fake = installFakeSupabase();
  store.cookies.set(ACCESS_COOKIE, ADMIN_TOKEN);
  const supabaseFetch = globalThis.fetch;
  const backend: Backend = {
    fake,
    submissions: [],
    flags: [],
    records: new Map(),
    rpcCalls: [],
    signs: [],
    restPaths: () =>
      fake.callsTo("rest").map((c) => c.url.split("/rest/v1/")[1] ?? ""),
    override: null,
    apiCalls: [],
  };

  /** The override's answer; a promise that resolves to nothing falls through to the built-in answer */
  const overridden = async (call: Call): Promise<Answer | undefined> => {
    const custom = backend.override?.(call);
    return custom === undefined ? undefined : await custom;
  };

  const answerRest = (call: Call): Answer => {
    const url = new URL(call.url);
    const table = url.pathname.split("/rest/v1/")[1] ?? "";
    const q = url.searchParams;
    if (table.startsWith("rpc/")) {
      const name = table.slice(4);
      const body = (call.body ?? {}) as Record<string, unknown>;
      backend.rpcCalls.push({ name, body });
      if (name === "approve_submission" || name === "reject_submission")
        backend.submissions = backend.submissions.filter(
          (s) => s.id !== body.submission_id,
        );
      if (name === "resolve_flag") {
        const f = backend.flags.find((x) => x.id === body.flag_id);
        if (f) {
          f.status = "resolved";
          f.resolved_by = "9a8b7c6d-0000-4000-8000-000000000000";
          f.resolved_at = "2026-11-16T15:00:00+00:00";
          f.resolution_note = String(body.note);
        }
      }
      return { status: 200, body: null };
    }
    if (table === "purchase_submissions") {
      const id = q.get("id");
      if (id !== null) {
        const row = backend.records.get(`purchase_submissions:${id.slice(3)}`);
        return { status: 200, body: row ? [row] : [] };
      }
      const pending = backend.submissions
        .filter((s) => (s.status ?? "pending") === "pending")
        .sort((a, b) => cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
      const { limit } = parseRange(q);
      const rows = pending.slice(0, limit);
      return {
        status: rows.length < pending.length ? 206 : 200,
        headers: {
          "Content-Range":
            pending.length === 0
              ? "*/0"
              : `0-${rows.length - 1}/${pending.length}`,
        },
        body: rows.map((r) => {
          const copy: Record<string, unknown> = { ...r };
          delete copy.status;
          return copy;
        }),
      };
    }
    if (table === "flags") {
      if (q.get("select") === "reference_id,details") {
        const inList = (q.get("reference_id") ?? "")
          .replace(/^in\.\(|\)$/g, "")
          .split(",");
        return {
          status: 200,
          body: backend.flags
            .filter(
              (f) =>
                f.type === "photo_suspect" &&
                f.status === "open" &&
                inList.includes(f.reference_id),
            )
            .map((f) => ({ reference_id: f.reference_id, details: f.details })),
        };
      }
      const idFilter = q.get("id");
      let rows = backend.flags;
      if (idFilter !== null)
        rows = rows.filter((f) => f.id === idFilter.slice(3));
      const status = q.get("status")?.slice(3);
      if (status) rows = rows.filter((f) => f.status === status);
      const type = q.get("type")?.slice(3);
      if (type) rows = rows.filter((f) => f.type === type);
      const key = status === "resolved" ? "resolved_at" : "created_at";
      rows = [...rows].sort(
        (a, b) =>
          cmp(String(b[key] ?? ""), String(a[key] ?? "")) || cmp(b.id, a.id),
      );
      const { limit, offset } = parseRange(q);
      if (offset > 0 && offset >= rows.length)
        return { status: 416, body: { code: "PGRST103" } };
      return { status: 200, body: rows.slice(offset, offset + limit) };
    }
    // sale_lines, refunds, shifts: a record by id
    const id = q.get("id")?.slice(3) ?? "";
    const row = backend.records.get(`${table}:${id}`);
    return { status: 200, body: row ? [row] : [] };
  };
  fake.on("rest", async (call) => (await overridden(call)) ?? answerRest(call));

  const answerSign = (call: Call): Answer => {
    const path = decodeURIComponent(
      call.url.split("/storage/v1/object/sign/")[1] ?? "",
    );
    backend.signs.push(path);
    return {
      status: 200,
      body: {
        signedURL: `/object/sign/${path}?token=SIGNED-TOKEN-${backend.signs.length}`,
      },
    };
  };
  fake.on("sign", async (call) => (await overridden(call)) ?? answerSign(call));

  type Handler = (
    request: Request,
    ctx: { params: Promise<{ id: string }> },
  ) => Response | Promise<Response>;
  function dispatch(url: URL, method: string): Handler | null {
    const p = url.pathname;
    if (p === "/api/admin/approvals" && method === "GET")
      return () => approvalsRoute();
    if (p === "/api/admin/approvals/action" && method === "POST")
      return (r) => actionRoute(r);
    if (p === "/api/admin/photo" && method === "POST")
      return (r) => photoRoute(r);
    if (p === "/api/admin/flags" && method === "GET")
      return (r) => flagsRoute(r);
    const resolve = /^\/api\/admin\/flags\/([^/]+)\/resolve$/.exec(p);
    if (resolve && method === "POST") return (r, ctx) => resolveRoute(r, ctx);
    const one = /^\/api\/admin\/flags\/([^/]+)$/.exec(p);
    if (one && method === "GET") return (r, ctx) => flagRoute(r, ctx);
    return null;
  }

  // The browser's fetch: `/api/admin/...` goes to the route handlers, the rest to the fake
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const raw = String(input);
      if (!raw.startsWith("/api/admin/"))
        return supabaseFetch(input as string, init);
      const method = init.method ?? "GET";
      backend.apiCalls.push(`${method} ${raw}`);
      const url = new URL(raw, "http://app.test");
      const handler = dispatch(url, method);
      if (!handler) return new Response("not found", { status: 404 });
      const id = url.pathname.split("/")[4] ?? "";
      const request = new Request(url, {
        method,
        headers: init.headers as HeadersInit,
        body: init.body as BodyInit | undefined,
      });
      return handler(request, { params: Promise.resolve({ id }) });
    }),
  );
  return backend;
}
