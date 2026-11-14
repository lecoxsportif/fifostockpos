import { AUTH_TIMEOUT_MS, SIGN_OUT_TIMEOUT_MS } from "./constants";
import { createGoTrueClient, type Fetcher } from "./gotrue-client";
import { AuthError, type AuthErrorKind } from "./types";

const URL_ = "http://127.0.0.1:54321";
const KEY = "anon-key";
const NOW = Date.UTC(2026, 10, 14);

type Reply = { status: number; body?: unknown; raw?: string };
function setup(reply: Reply | Error | "hang") {
  const calls: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }> = [];
  const fetch: Fetcher = (url, init) => {
    calls.push({ url, ...init });
    if (reply === "hang")
      return new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        ),
      );
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({
      status: reply.status,
      text: async () =>
        reply.raw ??
        (reply.body === undefined ? "" : JSON.stringify(reply.body)),
    });
  };
  const client = createGoTrueClient({
    supabaseUrl: `${URL_}/`,
    supabaseAnonKey: KEY,
    fetch,
    now: () => NOW,
  });
  return { client, calls };
}

const tokenBody = {
  access_token: "acc",
  refresh_token: "ref",
  expires_in: 3600,
  expires_at: 1_900_000_000,
  user: { id: "u-1", email: "a@b.co" },
};
const kindOf = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: unknown) => (e instanceof AuthError ? e.kind : String(e)),
  );

describe("C. the real GoTrue client", () => {
  it("C1: sign-in sends the exact request", async () => {
    const { client, calls } = setup({ status: 200, body: tokenBody });
    await client.signInWithPassword("a@b.co", " pw ");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${URL_}/auth/v1/token?grant_type=password`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers).toEqual({
      apikey: KEY,
      "Content-Type": "application/json",
    });
    expect(Object.keys(JSON.parse(calls[0].body!)).sort()).toEqual([
      "email",
      "password",
    ]);
    expect(JSON.parse(calls[0].body!).password).toBe(" pw ");
  });

  it("C2: refresh, profile and logout send the exact requests", async () => {
    const r = setup({ status: 200, body: tokenBody });
    await r.client.refreshSession("old-refresh");
    expect(r.calls[0].url).toBe(
      `${URL_}/auth/v1/token?grant_type=refresh_token`,
    );
    expect(r.calls[0].method).toBe("POST");
    expect(JSON.parse(r.calls[0].body!)).toEqual({
      refresh_token: "old-refresh",
    });

    const p = setup({ status: 200, body: [{ role: "cashier", active: true }] });
    await expect(p.client.fetchProfile("tok", "u-1")).resolves.toEqual({
      role: "cashier",
      active: true,
    });
    expect(p.calls[0].url).toBe(
      `${URL_}/rest/v1/profiles?select=role,active&id=eq.u-1`,
    );
    expect(p.calls[0].method).toBe("GET");
    expect(p.calls[0].headers).toMatchObject({
      apikey: KEY,
      Authorization: "Bearer tok",
    });
    expect(p.calls[0].body).toBeUndefined();

    const o = setup({ status: 204 });
    await o.client.signOut("tok");
    expect(o.calls[0].url).toBe(`${URL_}/auth/v1/logout?scope=local`);
    expect(o.calls[0].method).toBe("POST");
    expect(o.calls[0].headers.Authorization).toBe("Bearer tok");
  });

  const signInCases: Array<[string, Reply | Error, AuthErrorKind]> = [
    [
      "400 invalid_credentials",
      { status: 400, body: { code: 400, error_code: "invalid_credentials" } },
      "invalid_credentials",
    ],
    ["fetch rejection", new TypeError("Network request failed"), "offline"],
    [
      "429",
      { status: 429, body: { error_code: "over_request_rate_limit" } },
      "rate_limited",
    ],
    ["403", { status: 403, body: { error_code: "user_banned" } }, "banned"],
    [
      "422",
      { status: 422, body: { error_code: "validation_failed" } },
      "invalid_request",
    ],
    ["500", { status: 500, body: { msg: "boom" } }, "server"],
    [
      "non-JSON 502",
      { status: 502, raw: "<html>Bad gateway</html>" },
      "server",
    ],
  ];
  it.each(signInCases)("C3: sign-in %s maps to %s", async (_n, reply, kind) => {
    const { client } = setup(reply);
    await expect(
      kindOf(client.signInWithPassword("a@b.co", "x")),
    ).resolves.toBe(kind);
  });

  it("C4: a request that outlasts AUTH_TIMEOUT_MS is aborted and is a timeout", async () => {
    jest.useFakeTimers();
    try {
      const { client, calls } = setup("hang");
      const result = kindOf(client.signInWithPassword("a@b.co", "x"));
      jest.advanceTimersByTime(AUTH_TIMEOUT_MS - 1);
      expect(calls[0].signal?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      await expect(result).resolves.toBe("timeout");
      expect(calls[0].signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("C5: sign-out uses the shorter timeout", async () => {
    jest.useFakeTimers();
    try {
      const { client } = setup("hang");
      const result = kindOf(client.signOut("tok"));
      jest.advanceTimersByTime(SIGN_OUT_TIMEOUT_MS);
      await expect(result).resolves.toBe("timeout");
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([400, 401, 403])(
    "C6: refresh answering %i is session_ended",
    async (status) => {
      const { client } = setup({
        status,
        body: { error_code: "refresh_token_not_found" },
      });
      await expect(kindOf(client.refreshSession("r"))).resolves.toBe(
        "session_ended",
      );
    },
  );

  it.each<[string, Reply | Error, AuthErrorKind]>([
    ["429", { status: 429 }, "rate_limited"],
    ["500", { status: 500 }, "server"],
    ["fetch rejection", new Error("down"), "offline"],
  ])("C7: refresh %s is not session_ended", async (_n, reply, kind) => {
    const { client } = setup(reply);
    await expect(kindOf(client.refreshSession("r"))).resolves.toBe(kind);
  });

  it("C8: profile 401 is unauthorized, other failures are server or offline", async () => {
    await expect(
      kindOf(setup({ status: 401 }).client.fetchProfile("t", "u")),
    ).resolves.toBe("unauthorized");
    await expect(
      kindOf(setup({ status: 500 }).client.fetchProfile("t", "u")),
    ).resolves.toBe("server");
    await expect(
      kindOf(setup(new Error("x")).client.fetchProfile("t", "u")),
    ).resolves.toBe("offline");
  });

  it("C9: expires_at is used when present, else now + expires_in; the profile [] answer is null", async () => {
    const withAt = setup({ status: 200, body: tokenBody });
    await expect(
      withAt.client.signInWithPassword("a@b.co", "x"),
    ).resolves.toEqual({
      accessToken: "acc",
      refreshToken: "ref",
      expiresAt: 1_900_000_000,
      userId: "u-1",
      email: "a@b.co",
    });
    const noAt = { ...tokenBody, expires_at: undefined };
    const without = setup({ status: 200, body: noAt });
    const t = await without.client.signInWithPassword("a@b.co", "x");
    expect(t.expiresAt).toBe(Math.floor(NOW / 1000) + 3600);

    await expect(
      setup({ status: 200, body: [] }).client.fetchProfile("t", "u"),
    ).resolves.toBeNull();
  });

  it("C10: an unexpected 200 body is a server error", async () => {
    await expect(
      kindOf(
        setup({ status: 200, body: { nope: 1 } }).client.signInWithPassword(
          "a",
          "b",
        ),
      ),
    ).resolves.toBe("server");
    await expect(
      kindOf(
        setup({ status: 200, body: { nope: 1 } }).client.fetchProfile("t", "u"),
      ),
    ).resolves.toBe("server");
  });
});
