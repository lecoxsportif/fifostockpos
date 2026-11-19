import { AdminApiError, type AdminApi, type AdminResponse } from "../api";

export type FakeCount = number | AdminApiError;

export interface FakeRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeSign {
  bucket: string;
  path: string;
  expiresInSeconds: number;
}

export interface FakeFunctionCall {
  name: string;
  body: unknown;
}

export interface FakeRequestMatcher {
  /** Case-insensitive; omitted matches any method. */
  method?: string;
  /** Matches as a prefix of the requested path. */
  path: string;
}

export type FakeRequestHandler =
  | {
      status?: number;
      headers?: Record<string, string>;
      /** A string is returned as is by `text()`, anything else as JSON. */
      body?: unknown;
    }
  | AdminApiError;

export interface FakeAdminApi extends AdminApi {
  /** What the next answers are: a count, or an error to throw. */
  pending: FakeCount;
  flags: FakeCount;
  /** While set, answers (count, request) wait for it (a request "in flight"). */
  hold: Promise<void> | null;
  /** Every count call as `table?filter`, in order. */
  calls: string[];
  /** Every `request` call in order; `body` as passed, not stringified. */
  requests: FakeRequest[];
  /** Every `signStoragePath` call in order. */
  signs: FakeSign[];
  /** When set, `signStoragePath` throws it. */
  signError: AdminApiError | null;
  /** Every `invokeFunction` call in order; `body` as passed, not stringified. */
  functionCalls: FakeFunctionCall[];
  /**
   * Scripts the answer of `invokeFunction` for `name`; the first registered match wins. A
   * function is called with the body, so one handler can answer several actions.
   */
  onFunction(
    name: string,
    handler: FakeRequestHandler | ((body: unknown) => FakeRequestHandler),
  ): void;
  invokeFunction: jest.Mock<Promise<AdminResponse>, [string, unknown]>;
  /** Scripts an answer for `request`; the first registered match wins. */
  onRequest(matcher: FakeRequestMatcher, handler: FakeRequestHandler): void;
  count: jest.Mock<Promise<number>, [string, string]>;
  request: jest.Mock;
  signStoragePath: jest.Mock<Promise<string>, [string, string, number]>;
}

/** A stand-in for `getAdminApi()` in tests: no network, answers are set by the test. */
export function makeFakeAdminApi(
  initial: { pending?: FakeCount; flags?: FakeCount } = {},
): FakeAdminApi {
  const scripted: Array<{
    matcher: FakeRequestMatcher;
    handler: FakeRequestHandler;
  }> = [];

  const functions: Array<{
    name: string;
    handler: FakeRequestHandler | ((body: unknown) => FakeRequestHandler);
  }> = [];

  const answer = (h: FakeRequestHandler): AdminResponse => {
    if (h instanceof AdminApiError) throw h;
    const headers = h.headers ?? {};
    const text =
      typeof h.body === "string"
        ? h.body
        : h.body === undefined
          ? ""
          : JSON.stringify(h.body);
    return {
      status: h.status ?? 200,
      headers: {
        get: (n: string) =>
          Object.entries(headers).find(
            ([k]) => k.toLowerCase() === n.toLowerCase(),
          )?.[1] ?? null,
      },
      text: async () => text,
    };
  };

  const api: FakeAdminApi = {
    pending: initial.pending ?? 0,
    flags: initial.flags ?? 0,
    hold: null,
    calls: [],
    requests: [],
    signs: [],
    signError: null,
    functionCalls: [],
    onFunction(name, handler) {
      functions.push({ name, handler });
    },
    invokeFunction: jest.fn(
      async (name: string, body: unknown): Promise<AdminResponse> => {
        api.functionCalls.push({ name, body });
        const hold = api.hold;
        if (hold) await hold;
        const hit = functions.find((f) => f.name === name);
        if (!hit) throw new AdminApiError("server");
        return answer(
          typeof hit.handler === "function" ? hit.handler(body) : hit.handler,
        );
      },
    ),
    onRequest(matcher, handler) {
      scripted.push({ matcher, handler });
    },
    count: jest.fn(async (table: string, filter: string) => {
      api.calls.push(`${table}?${filter}`);
      const hold = api.hold;
      if (hold) await hold;
      const v = table === "flags" ? api.flags : api.pending;
      if (v instanceof AdminApiError) throw v;
      return v;
    }),
    request: jest.fn(
      async (
        method: string,
        path: string,
        opts: { headers?: Record<string, string>; body?: unknown } = {},
      ): Promise<AdminResponse> => {
        api.requests.push({
          method,
          path,
          headers: opts.headers ?? {},
          body: opts.body,
        });
        const hold = api.hold;
        if (hold) await hold;
        const hit = scripted.find(
          ({ matcher }) =>
            path.startsWith(matcher.path) &&
            (matcher.method === undefined ||
              matcher.method.toLowerCase() === method.toLowerCase()),
        );
        if (!hit) throw new AdminApiError("server");
        const h = hit.handler;
        if (h instanceof AdminApiError) throw h;
        const headers = h.headers ?? {};
        const text =
          typeof h.body === "string"
            ? h.body
            : h.body === undefined
              ? ""
              : JSON.stringify(h.body);
        return {
          status: h.status ?? 200,
          headers: {
            get: (n: string) =>
              Object.entries(headers).find(
                ([k]) => k.toLowerCase() === n.toLowerCase(),
              )?.[1] ?? null,
          },
          text: async () => text,
        };
      },
    ),
    signStoragePath: jest.fn(
      async (bucket: string, path: string, expiresInSeconds: number) => {
        api.signs.push({ bucket, path, expiresInSeconds });
        if (api.signError) throw api.signError;
        return `https://signed.test/${bucket}/${path}?n=${api.signs.length}`;
      },
    ),
  };
  return api;
}
