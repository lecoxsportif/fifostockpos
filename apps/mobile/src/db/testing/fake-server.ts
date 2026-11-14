/**
 * A mocked Supabase PostgREST for Jest. It implements `ignore-duplicates`, the plain
 * shift insert (409 `shifts_pkey` on a repeat) and `rpc/close_shift` (55000 when already
 * closed), logs every request, and lets a test script failures. It also answers the
 * Storage upload endpoint of the `purchase-photos` bucket the way the real service does:
 * every error is HTTP 400 with the code in the JSON body (`statusCode`).
 */
import type { FetchLike, HttpResponse } from "../types";

export interface LoggedRequest {
  method: string;
  url: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  /** The raw bytes of a Storage upload. */
  bytes?: Uint8Array;
  /** Short label such as "POST shifts" or "POST rpc/close_shift". */
  label: string;
}

export interface ScriptedAnswer {
  status: number;
  body?: unknown;
  /** Raw text instead of JSON (for a body that is not JSON). */
  text?: string;
}

type Rule = {
  match: (req: LoggedRequest) => boolean;
  answer: ScriptedAnswer | "throw" | "lost" | "hang";
  times: number;
};

const STORAGE_PREFIX = "/storage/v1/object/purchase-photos/";

const answer = (
  status: number,
  body?: unknown,
  text?: string,
): HttpResponse => ({
  status,
  text: async () => text ?? (body === undefined ? "" : JSON.stringify(body)),
});

export class FakeServer {
  readonly requests: LoggedRequest[] = [];
  readonly tables: Record<string, Record<string, Record<string, unknown>>> = {};
  /** Tokens the server accepts; anything else answers 401. */
  validTokens = new Set<string>(["token-1"]);
  /** Stored photos by path inside the bucket (`<user id>/<file>`). */
  readonly objects: Record<string, { bytes: Uint8Array; contentType: string }> =
    {};
  private rules: Rule[] = [];
  private closed = new Set<string>();

  /**
   * Answer the next `times` requests that match with a scripted failure. "lost" applies
   * the request on the server and then fails the response, like a dropped connection.
   */
  failNext(
    match: string | ((req: LoggedRequest) => boolean),
    result: ScriptedAnswer | "throw" | "lost" | "hang",
    times = 1,
  ): void {
    const fn =
      typeof match === "string"
        ? (r: LoggedRequest) => r.label === match
        : match;
    this.rules.push({ match: fn, answer: result, times });
  }

  rowsOf(table: string): Record<string, unknown>[] {
    return Object.values(this.tables[table] ?? {});
  }

  labels(): string[] {
    return this.requests.map((r) => r.label);
  }

  /** Requests being answered right now, and the most there ever were at once. */
  inFlight = 0;
  maxInFlight = 0;

  readonly fetch: FetchLike = async (url, init) => {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await Promise.resolve(); // a real request takes time
      return await this.handle(url, init);
    } finally {
      this.inFlight--;
    }
  };

  private readonly handle: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const isStorage = parsed.pathname.startsWith(STORAGE_PREFIX);
    const path = isStorage
      ? `storage/${parsed.pathname.slice(STORAGE_PREFIX.length)}`
      : parsed.pathname.replace("/rest/v1/", "");
    const req: LoggedRequest = {
      method: init.method,
      url,
      path,
      query: parsed.searchParams,
      headers: init.headers,
      body:
        typeof init.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
      bytes: typeof init.body === "string" ? undefined : init.body,
      label: `${init.method} ${path}`,
    };
    this.requests.push(req);

    const rule = this.rules.find((r) => r.times > 0 && r.match(req));
    if (rule) {
      rule.times--;
      if (rule.answer === "throw")
        throw new TypeError("Network request failed");
      if (rule.answer === "hang") {
        // No answer until the client aborts.
        await new Promise<never>((_, reject) => {
          const abort = () => reject(new Error("The operation was aborted"));
          if (init.signal?.aborted) abort();
          init.signal?.addEventListener("abort", abort);
        });
        throw new Error("unreachable");
      }
      if (rule.answer === "lost") {
        this.apply(req);
        throw new TypeError("Network request failed");
      }
      return answer(rule.answer.status, rule.answer.body, rule.answer.text);
    }
    return this.apply(req);
  };

  private applyStorage(req: LoggedRequest): HttpResponse {
    const token = (req.headers.Authorization ?? "").replace("Bearer ", "");
    if (!this.validTokens.has(token)) {
      return answer(400, {
        statusCode: "400",
        error: "InvalidJWT",
        message: '"exp" claim timestamp check failed',
      });
    }
    // No UPDATE policy: an upsert is refused (the app never sends x-upsert).
    if (req.headers["x-upsert"] !== undefined) {
      return answer(400, {
        statusCode: "403",
        error: "Unauthorized",
        message: "new row violates row-level security policy",
      });
    }
    const objectPath = req.path.slice("storage/".length);
    if (objectPath in this.objects) {
      return answer(400, {
        statusCode: "409",
        error: "Duplicate",
        message: "The resource already exists",
      });
    }
    this.objects[objectPath] = {
      bytes: req.bytes ?? new Uint8Array(),
      contentType: req.headers["Content-Type"] ?? "",
    };
    return answer(200, { Id: "id-1", Key: `purchase-photos/${objectPath}` });
  }

  private apply(req: LoggedRequest): HttpResponse {
    const path = req.path;
    if (path.startsWith("storage/")) return this.applyStorage(req);

    const token = (req.headers.Authorization ?? "").replace("Bearer ", "");
    if (!this.validTokens.has(token)) {
      return answer(401, { code: "PGRST301", message: "JWT expired" });
    }

    if (path === "rpc/close_shift") {
      const id = String(req.body.shift_id);
      if (this.closed.has(id)) {
        return answer(400, {
          code: "55000",
          message: "shift is already closed",
        });
      }
      this.closed.add(id);
      const shift = this.tables.shifts?.[id];
      if (shift) shift.counted_cash = req.body.counted_cash;
      return answer(200, null);
    }

    const table = (this.tables[path] ??= {});
    const id = String(req.body.id);
    const exists = id in table;
    if (path === "shifts") {
      if (exists) {
        return answer(409, {
          code: "23505",
          message:
            'duplicate key value violates unique constraint "shifts_pkey"',
        });
      }
    } else if (exists && req.headers.Prefer?.includes("ignore-duplicates")) {
      return answer(201);
    } else if (exists) {
      return answer(409, {
        code: "23505",
        message: `duplicate key on ${path}_pkey`,
      });
    }
    table[id] = { ...req.body };
    return answer(201);
  }
}
