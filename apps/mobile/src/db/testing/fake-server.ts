/**
 * A mocked Supabase PostgREST for Jest. It implements `ignore-duplicates`, the plain
 * shift insert (409 `shifts_pkey` on a repeat) and `rpc/close_shift` (55000 when already
 * closed), logs every request, and lets a test script failures.
 */
import type { FetchLike, HttpResponse } from "../types";

export interface LoggedRequest {
  method: string;
  url: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Record<string, unknown>;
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
  answer: ScriptedAnswer | "throw" | "lost";
  times: number;
};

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
  private rules: Rule[] = [];
  private closed = new Set<string>();

  /**
   * Answer the next `times` requests that match with a scripted failure. "lost" applies
   * the request on the server and then fails the response, like a dropped connection.
   */
  failNext(
    match: string | ((req: LoggedRequest) => boolean),
    result: ScriptedAnswer | "throw" | "lost",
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

  readonly fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const path = parsed.pathname.replace("/rest/v1/", "");
    const req: LoggedRequest = {
      method: init.method,
      url,
      path,
      query: parsed.searchParams,
      headers: init.headers,
      body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
      label: `${init.method} ${path}`,
    };
    this.requests.push(req);

    const rule = this.rules.find((r) => r.times > 0 && r.match(req));
    if (rule) {
      rule.times--;
      if (rule.answer === "throw")
        throw new TypeError("Network request failed");
      if (rule.answer === "lost") {
        this.apply(req);
        throw new TypeError("Network request failed");
      }
      return answer(rule.answer.status, rule.answer.body, rule.answer.text);
    }
    return this.apply(req);
  };

  private apply(req: LoggedRequest): HttpResponse {
    const path = req.path;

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
