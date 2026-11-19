import { AuthError } from "../auth";
import { ACCOUNTS, makeEnv, seedStore } from "../auth/testing/harness";
import {
  AdminApiError,
  createAdminApi,
  type AdminApi,
  type AdminFetch,
  type RawResponse,
} from "./api";
import { ADMIN_REQUEST_TIMEOUT_MS } from "./constants";

const URL_ = "https://proj.supabase.test";
const ANON = "anon-key-123";

const reply = (
  status: number,
  body = "",
  headers: Record<string, string> = {},
): RawResponse => ({
  status,
  headers: {
    get: (n) =>
      Object.entries(headers).find(
        ([k]) => k.toLowerCase() === n.toLowerCase(),
      )?.[1] ?? null,
  },
  text: async () => body,
});

function setup(
  answers: Array<RawResponse | Error>,
  over: { url?: string; tokens?: string[]; refresh?: () => Promise<void> } = {},
) {
  const calls: Array<Parameters<AdminFetch>> = [];
  const fetch: AdminFetch = jest.fn(async (...args: Parameters<AdminFetch>) => {
    calls.push(args);
    const a = answers.shift();
    if (!a) throw new Error("no answer queued");
    if (a instanceof Error) throw a;
    return a;
  });
  const tokens = over.tokens ?? ["tok-1", "tok-2"];
  let t = 0;
  const session = {
    getAccessToken: jest.fn(async () => tokens[Math.min(t, tokens.length - 1)]),
    refresh: jest.fn(
      over.refresh ??
        (async () => {
          t += 1;
        }),
    ),
  };
  const api = createAdminApi({
    supabaseUrl: over.url ?? URL_,
    supabaseAnonKey: ANON,
    session,
    fetch,
  });
  return { api, calls, fetch, session };
}

const kindOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof AdminApiError ? e.kind : `other:${String(e)}`;
  }
  return "resolved";
};

describe("D1: count sends the exact request", () => {
  it("HEAD with apikey, bearer and Prefer, no Range", async () => {
    const { api, calls } = setup([reply(200, "", { "Content-Range": "*/0" })]);
    await api.count("purchase_submissions", "status=eq.pending");
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe(
      `${URL_}/rest/v1/purchase_submissions?status=eq.pending&select=id`,
    );
    expect(init.method).toBe("HEAD");
    expect(init.headers).toEqual({
      apikey: ANON,
      Authorization: "Bearer tok-1",
      Prefer: "count=exact",
    });
    expect(init.headers).not.toHaveProperty("Range");
  });
});

describe("D2: Content-Range parsing", () => {
  it.each([
    [200, "*/0", 0],
    [200, "*/7", 7],
    [206, "0-0/42", 42],
    [200, "0-8/9", 9],
    [200, "*/12345", 12345],
  ])("status %i %s gives %i", async (status, range, n) => {
    const { api } = setup([reply(status, "", { "Content-Range": range })]);
    await expect(api.count("flags", "status=eq.open")).resolves.toBe(n);
  });

  it.each([["*/*"], ["*/abc"], ["*/-1"], ["0-1/"], ["garbage"]])(
    "%s is bad_response",
    async (range) => {
      const { api } = setup([reply(200, "", { "Content-Range": range })]);
      expect(await kindOf(api.count("flags", "x=1"))).toBe("bad_response");
    },
  );

  it("a missing header is bad_response", async () => {
    const { api } = setup([reply(200)]);
    expect(await kindOf(api.count("flags", "x=1"))).toBe("bad_response");
  });
});

describe("D3: URL and request", () => {
  it("a trailing slash on the base URL does not double the slash", async () => {
    const { api, calls } = setup([reply(200, "", { "Content-Range": "*/1" })], {
      url: `${URL_}///`,
    });
    await api.count("flags", "status=eq.open");
    expect(calls[0][0]).toBe(`${URL_}/rest/v1/flags?status=eq.open&select=id`);
  });

  it("GET and POST send the same auth headers, POST adds the JSON body", async () => {
    const { api, calls } = setup([reply(200, "[]"), reply(201, "{}")]);
    await api.request("GET", "items?select=id");
    await api.request("POST", "rpc/do_it", { body: { a: 1 } });
    const auth = { apikey: ANON, Authorization: "Bearer tok-1" };
    expect(calls[0][1].headers).toEqual(auth);
    expect(calls[0][1].body).toBeUndefined();
    expect(calls[1][1].headers).toEqual({
      ...auth,
      "Content-Type": "application/json",
    });
    expect(calls[1][1].body).toBe('{"a":1}');
    expect(calls[1][0]).toBe(`${URL_}/rest/v1/rpc/do_it`);
  });

  it("returns the status, headers and body of a 2xx answer", async () => {
    const { api } = setup([reply(200, '[{"id":1}]', { "X-A": "b" })]);
    const res = await api.request("GET", "items");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-a")).toBe("b");
    expect(await res.text()).toBe('[{"id":1}]');
  });
});

describe("D4: error mapping", () => {
  it("a rejected fetch is offline", async () => {
    const { api } = setup([new TypeError("Network request failed")]);
    expect(await kindOf(api.request("GET", "x"))).toBe("offline");
  });

  it("no answer within the timeout is timeout, and the request is aborted", async () => {
    jest.useFakeTimers();
    try {
      let aborted = false;
      const fetch: AdminFetch = (_u, init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        });
      const api = createAdminApi({
        supabaseUrl: URL_,
        supabaseAnonKey: ANON,
        session: { getAccessToken: async () => "t", refresh: async () => {} },
        fetch,
      });
      const p = kindOf(api.count("flags", "x=1"));
      await jest.advanceTimersByTimeAsync(ADMIN_REQUEST_TIMEOUT_MS - 1);
      expect(aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(await p).toBe("timeout");
      expect(aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ["403", reply(403, "{}"), "forbidden"],
    [
      "42501 body",
      reply(400, '{"code":"42501","message":"secret"}'),
      "forbidden",
    ],
    ["500", reply(500, "{}"), "server"],
    ["502 non-JSON", reply(502, "<html>bad gateway</html>"), "server"],
    ["404", reply(404, "{}"), "server"],
  ])("%s", async (_n, answer, kind) => {
    const { api } = setup([answer]);
    expect(await kindOf(api.request("GET", "x"))).toBe(kind);
  });
});

describe("D5: 401 refreshes once", () => {
  it("refreshes, repeats with the new token and uses the second answer", async () => {
    const { api, calls, session } = setup([
      reply(401, "{}"),
      reply(200, "", { "Content-Range": "*/3" }),
    ]);
    await expect(api.count("flags", "x=1")).resolves.toBe(3);
    expect(session.refresh).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(calls[0][1].headers.Authorization).toBe("Bearer tok-1");
    expect(calls[1][1].headers.Authorization).toBe("Bearer tok-2");
  });

  it("a second 401 is unauthorized after exactly two requests and one refresh", async () => {
    const { api, calls, session } = setup([reply(401), reply(401)]);
    expect(await kindOf(api.request("GET", "x"))).toBe("unauthorized");
    expect(calls).toHaveLength(2);
    expect(session.refresh).toHaveBeenCalledTimes(1);
  });

  it("a PGRST301 body is treated like a 401", async () => {
    const { api, calls, session } = setup([
      reply(400, '{"code":"PGRST301"}'),
      reply(200, "ok"),
    ]);
    await api.request("GET", "x");
    expect(session.refresh).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
  });

  it("PGRST303 twice is unauthorized", async () => {
    const { api } = setup([
      reply(401, '{"code":"PGRST303"}'),
      reply(401, '{"code":"PGRST303"}'),
    ]);
    expect(await kindOf(api.request("GET", "x"))).toBe("unauthorized");
  });

  it.each([
    ["offline", new AuthError("offline"), "offline"],
    ["timeout", new AuthError("timeout"), "timeout"],
    ["session_ended", new AuthError("session_ended"), "unauthorized"],
    ["Signed out", new Error("Signed out"), "unauthorized"],
  ])(
    "a refresh that throws %s gives %s with no third request",
    async (_n, err, kind) => {
      const { api, calls } = setup([reply(401), reply(200)], {
        refresh: async () => {
          throw err;
        },
      });
      expect(await kindOf(api.request("GET", "x"))).toBe(kind);
      expect(calls).toHaveLength(1);
    },
  );
});

describe("D6: single-flight through the real auth service", () => {
  it("10 concurrent counts on an expired token cause one refreshSession", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.admin, { tokens: { expiresAt: 1 } });
    await env.service.start();
    const fetch: AdminFetch = async () =>
      reply(200, "", { "Content-Range": "*/1" });
    const api: AdminApi = createAdminApi({
      supabaseUrl: URL_,
      supabaseAnonKey: ANON,
      session: env.service.session,
      fetch,
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => api.count("flags", "status=eq.open")),
    );
    expect(results).toEqual(Array(10).fill(1));
    expect(env.client.refreshSession).toHaveBeenCalledTimes(1);
  });
});

describe("D7: errors hold no secrets", () => {
  it("no token, body or anon key in any error message", async () => {
    const body = '{"code":"XX000","message":"leaked-body-text"}';
    for (const answer of [
      reply(500, body),
      reply(403, body),
      reply(401, body),
    ]) {
      const { api } = setup([answer, answer]);
      let msg = "";
      try {
        await api.request("GET", "x");
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).not.toBe("");
      expect(msg).not.toContain("leaked-body-text");
      expect(msg).not.toContain("tok-");
      expect(msg).not.toContain(ANON);
    }
  });
});

describe("E1: request() exposes status and code", () => {
  const info = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      const err = e as AdminApiError;
      return { kind: err.kind, status: err.status, code: err.code };
    }
    return "resolved";
  };

  it.each([
    [400, '{"code":"22023","message":"reason is required"}', "server", "22023"],
    [500, '{"code":"55000"}', "server", "55000"],
    [500, '{"code":"P0002"}', "server", "P0002"],
    [403, '{"code":"42501"}', "forbidden", "42501"],
    [400, '{"code":"22P02"}', "server", "22P02"],
    [404, '{"code":"PGRST202"}', "server", "PGRST202"],
    [400, "not json", "server", undefined],
    [400, '{"code":22023}', "server", undefined],
    [400, "{}", "server", undefined],
    [400, "", "server", undefined],
  ])("HTTP %i %s", async (status, body, kind, code) => {
    const { api } = setup([reply(status, body)]);
    expect(await info(api.request("POST", "rpc/x"))).toEqual({
      kind,
      status,
      code,
    });
  });

  it("401 twice is unauthorized with status 401", async () => {
    const { api } = setup([reply(401), reply(401)]);
    expect(await info(api.request("GET", "x"))).toEqual({
      kind: "unauthorized",
      status: 401,
      code: undefined,
    });
  });

  it("offline has no status or code", async () => {
    const { api } = setup([new TypeError("down")]);
    expect(await info(api.request("GET", "x"))).toEqual({
      kind: "offline",
      status: undefined,
      code: undefined,
    });
  });

  it("the old constructor shapes still work", () => {
    const e = new AdminApiError("server", "m");
    expect([e.kind, e.message, e.status, e.code]).toEqual([
      "server",
      "m",
      undefined,
      undefined,
    ]);
    expect(new AdminApiError("offline").message).toBe(
      "Admin request failed: offline",
    );
  });

  it("a body with a bearer token, the anon key and a uuid stays out of message", async () => {
    const uuid = "5eed2000-0000-4000-8000-000000000001";
    const { api } = setup([
      reply(400, `{"message":"Bearer abc123 ${ANON} ${uuid}"}`),
    ]);
    let msg = "";
    try {
      await api.request("GET", "x");
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).not.toBe("");
    for (const s of ["Bearer abc123", "abc123", ANON, uuid])
      expect(msg).not.toContain(s);
  });
});

describe("E2: signStoragePath", () => {
  const SIGNED =
    '{"signedURL":"/object/sign/purchase-photos/a/b.jpg?token=T.K.N"}';
  const info = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      const err = e as AdminApiError;
      return { kind: err.kind, status: err.status, code: err.code };
    }
    return "resolved";
  };

  it("sends the exact request and returns the absolute URL", async () => {
    const { api, calls } = setup([reply(200, SIGNED)], { url: `${URL_}/` });
    const url = await api.signStoragePath("purchase-photos", "a/b.jpg", 300);
    expect(url).toBe(
      `${URL_}/storage/v1/object/sign/purchase-photos/a/b.jpg?token=T.K.N`,
    );
    expect(calls).toHaveLength(1);
    const [reqUrl, init] = calls[0];
    expect(reqUrl).toBe(
      `${URL_}/storage/v1/object/sign/purchase-photos/a/b.jpg`,
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      apikey: ANON,
      Authorization: "Bearer tok-1",
      "Content-Type": "application/json",
    });
    expect(init.body).toBe('{"expiresIn":300}');
  });

  it("encodes each path segment in the request and again in the answer", async () => {
    const { api, calls } = setup([
      reply(
        200,
        '{"signedURL":"/object/sign/purchase-photos/5eed0000-probe/p y.jpg?token=a%20b+c"}',
      ),
    ]);
    const url = await api.signStoragePath(
      "purchase-photos",
      "5eed0000-probe/p y.jpg",
      60,
    );
    expect(calls[0][0]).toBe(
      `${URL_}/storage/v1/object/sign/purchase-photos/5eed0000-probe/p%20y.jpg`,
    );
    expect(url).toBe(
      `${URL_}/storage/v1/object/sign/purchase-photos/5eed0000-probe/p%20y.jpg?token=a%20b+c`,
    );
  });

  it.each([
    [
      '{"statusCode":"404","error":"not_found","message":"Object not found","code":"NoSuchKey"}',
      "404",
    ],
    ['{"statusCode":"400","code":"InvalidRequest"}', "400"],
  ])("400 %s is server with the statusCode", async (body, code) => {
    const { api, session } = setup([reply(400, body)]);
    expect(
      await info(api.signStoragePath("purchase-photos", "x.jpg", 60)),
    ).toEqual({ kind: "server", status: 400, code });
    expect(session.refresh).not.toHaveBeenCalled();
  });

  it("a non-string statusCode gives code undefined", async () => {
    const { api } = setup([
      reply(400, '{"statusCode":404,"code":"NoSuchKey"}'),
    ]);
    expect(await info(api.signStoragePath("b", "x", 60))).toEqual({
      kind: "server",
      status: 400,
      code: undefined,
    });
  });

  it.each([
    ["HTTP 401", 401, "{}"],
    ["statusCode 403", 400, '{"statusCode":"403","message":"exp"}'],
    ["statusCode 401", 400, '{"statusCode":"401"}'],
  ])(
    "%s refreshes once and retries with the new token",
    async (_n, st, body) => {
      const { api, calls, session } = setup([
        reply(st, body),
        reply(200, SIGNED),
      ]);
      await expect(
        api.signStoragePath("purchase-photos", "a/b.jpg", 60),
      ).resolves.toBe(
        `${URL_}/storage/v1/object/sign/purchase-photos/a/b.jpg?token=T.K.N`,
      );
      expect(session.refresh).toHaveBeenCalledTimes(1);
      expect(calls[1][1].headers.Authorization).toBe("Bearer tok-2");
    },
  );

  it("a second statusCode 403 is unauthorized after one refresh", async () => {
    const b = '{"statusCode":"403"}';
    const { api, calls, session } = setup([reply(400, b), reply(400, b)]);
    expect(await info(api.signStoragePath("b", "x", 60))).toEqual({
      kind: "unauthorized",
      status: 400,
      code: "403",
    });
    expect(calls).toHaveLength(2);
    expect(session.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not json", "not json"],
    ["no signedURL", "{}"],
    ["signedURL not a string", '{"signedURL":5}'],
    ["relative without slash", '{"signedURL":"object/sign/x?token=T"}'],
    ["an empty body", ""],
  ])("a 200 with %s is bad_response", async (_n, body) => {
    const { api } = setup([reply(200, body)]);
    expect(await kindOf(api.signStoragePath("b", "x", 60))).toBe(
      "bad_response",
    );
  });

  it("no answer within 10 s is timeout", async () => {
    jest.useFakeTimers();
    try {
      const fetch: AdminFetch = (_u, init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("a")));
        });
      const api = createAdminApi({
        supabaseUrl: URL_,
        supabaseAnonKey: ANON,
        session: { getAccessToken: async () => "t", refresh: async () => {} },
        fetch,
      });
      const p = kindOf(api.signStoragePath("b", "x", 60));
      await jest.advanceTimersByTimeAsync(ADMIN_REQUEST_TIMEOUT_MS);
      expect(await p).toBe("timeout");
    } finally {
      jest.useRealTimers();
    }
  });

  it("a fetch that throws is offline", async () => {
    const { api } = setup([new TypeError("down")]);
    expect(await info(api.signStoragePath("b", "x", 60))).toEqual({
      kind: "offline",
      status: undefined,
      code: undefined,
    });
  });

  it.each([0, 1.5, NaN, -1, Infinity])(
    "expiresInSeconds %p throws a plain Error and sends nothing",
    async (n) => {
      const { api, fetch } = setup([reply(200, SIGNED)]);
      const err = await api.signStoragePath("b", "x", n).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(AdminApiError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("nothing reaches the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (m) => jest.spyOn(console, m).mockImplementation(() => {}),
    );
    try {
      const { api } = setup([
        reply(200, SIGNED),
        reply(400, '{"statusCode":"404"}'),
      ]);
      await api.signStoragePath("b", "a/b.jpg", 60);
      await api.signStoragePath("b", "a/b.jpg", 60).catch(() => {});
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("F1: invokeFunction (Edge Functions, #44)", () => {
  const errorOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e as AdminApiError;
    }
    throw new Error("resolved");
  };

  it("POSTs the body as JSON to /functions/v1/<name> with the apikey and the bearer", async () => {
    const { api, calls } = setup([reply(200, '{"users":[]}')]);
    const res = await api.invokeFunction("admin-users", { action: "list" });
    expect(await res.text()).toBe('{"users":[]}');
    const [url, init] = calls[0];
    expect(url).toBe(`${URL_}/functions/v1/admin-users`);
    expect(init.method).toBe("POST");
    expect(init.headers.apikey).toBe(ANON);
    expect(init.headers.Authorization).toBe("Bearer tok-1");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body ?? "")).toEqual({ action: "list" });
  });

  it("a 401 refreshes once and repeats with the new token", async () => {
    const { api, calls, session } = setup([
      reply(401, '{"code":"unauthorized"}'),
      reply(201, '{"id":"x"}'),
    ]);
    const res = await api.invokeFunction("admin-users", { action: "create" });
    expect(res.status).toBe(201);
    expect(session.refresh).toHaveBeenCalledTimes(1);
    expect(calls[1][1].headers.Authorization).toBe("Bearer tok-2");
  });

  it("a second 401 is unauthorized with the body code", async () => {
    const { api, calls } = setup([
      reply(401, '{"code":"unauthorized"}'),
      reply(401, '{"code":"unauthorized"}'),
    ]);
    const e = await errorOf(api.invokeFunction("admin-users", {}));
    expect(e.kind).toBe("unauthorized");
    expect(e.code).toBe("unauthorized");
    expect(calls).toHaveLength(2);
  });

  it("a 403 is forbidden with the body code", async () => {
    const { api } = setup([reply(403, '{"code":"forbidden","message":"no"}')]);
    const e = await errorOf(api.invokeFunction("admin-users", {}));
    expect(e.kind).toBe("forbidden");
    expect(e.code).toBe("forbidden");
    expect(e.status).toBe(403);
  });

  it("a 409 is a server error that carries the body code and no body text", async () => {
    const { api } = setup([
      reply(409, '{"code":"email_exists","message":"leaked-text"}'),
    ]);
    const e = await errorOf(api.invokeFunction("admin-users", {}));
    expect(e.kind).toBe("server");
    expect(e.code).toBe("email_exists");
    expect(e.status).toBe(409);
    expect(e.message).not.toContain("leaked-text");
  });

  it("a non-JSON failure is a server error without a code", async () => {
    const { api } = setup([reply(502, "<html>bad gateway</html>")]);
    const e = await errorOf(api.invokeFunction("admin-users", {}));
    expect(e.kind).toBe("server");
    expect(e.code).toBeUndefined();
  });

  it("no answer is offline", async () => {
    const { api } = setup([new Error("Network request failed")]);
    const e = await errorOf(api.invokeFunction("admin-users", {}));
    expect(e.kind).toBe("offline");
  });

  it("no answer in time is a timeout", async () => {
    jest.useFakeTimers();
    try {
      const fetch: AdminFetch = () => new Promise<RawResponse>(() => {});
      const api = createAdminApi({
        supabaseUrl: URL_,
        supabaseAnonKey: ANON,
        session: { getAccessToken: async () => "t", refresh: async () => {} },
        fetch,
      });
      const p = errorOf(api.invokeFunction("admin-users", {}));
      await jest.advanceTimersByTimeAsync(ADMIN_REQUEST_TIMEOUT_MS);
      expect((await p).kind).toBe("timeout");
    } finally {
      jest.useRealTimers();
    }
  });
});
