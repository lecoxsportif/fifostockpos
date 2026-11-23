// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessTokenExpiringIn,
  installFakeSupabase,
  stubSupabaseEnv,
  type FakeSupabase,
} from "./app/lib/test/fake-supabase";
import { config, proxy } from "./proxy";

let fake: FakeSupabase;

beforeEach(() => {
  stubSupabaseEnv();
  fake = installFakeSupabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function req(path: string, cookies: Record<string, string> = {}): NextRequest {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

const isPassThrough = (res: Response) =>
  res.headers.get("x-middleware-next") === "1";

describe("proxy", () => {
  it("runs on every route except static files, images and the favicon", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ["/", "/approvals", "/sign-in", "/nope", "/api/x"])
      expect(re.test(path)).toBe(true);
    for (const path of [
      "/_next/static/chunks/a.js",
      "/_next/image",
      "/favicon.ico",
    ])
      expect(re.test(path)).toBe(false);
  });

  it("redirects a request with no cookies to sign-in with the return-to path", async () => {
    const res = await proxy(req("/stock?x=1"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?next=%2Fstock%3Fx%3D1",
    );
    expect(fake.calls).toEqual([]);
  });

  it.each(["/sign-in", "/unavailable"])(
    "lets %s through without cookies",
    async (path) => {
      const res = await proxy(req(path));
      expect(isPassThrough(res)).toBe(true);
    },
  );

  it("does not refresh on /sign-in, so a dead session cannot loop", async () => {
    fake.on("refresh", { status: 400 });
    const res = await proxy(
      req("/sign-in", {
        "fsp-access": accessTokenExpiringIn(-10),
        "fsp-refresh": "r",
      }),
    );
    expect(isPassThrough(res)).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("passes valid cookies through with no call to Supabase", async () => {
    const res = await proxy(
      req("/approvals", {
        "fsp-access": accessTokenExpiringIn(3600),
        "fsp-refresh": "r",
      }),
    );
    expect(isPassThrough(res)).toBe(true);
    expect(fake.calls).toEqual([]);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("passes a stale or forged cookie through: the Admin check stops it, not the proxy", async () => {
    const res = await proxy(
      req("/approvals", { "fsp-access": "forged", "fsp-refresh": "x" }),
    );
    expect(isPassThrough(res)).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("gives the server components the visitor's path in a header it controls", async () => {
    const res = await proxy(
      req("/stock?x=1", { "fsp-access": accessTokenExpiringIn(3600) }),
    );
    expect(res.headers.get("x-middleware-request-x-fsp-path")).toBe(
      "/stock?x=1",
    );
    const forged = new NextRequest("http://localhost:3000/stock", {
      headers: {
        cookie: `fsp-access=${accessTokenExpiringIn(3600)}`,
        "x-fsp-path": "//evil",
      },
    });
    expect(
      (await proxy(forged)).headers.get("x-middleware-request-x-fsp-path"),
    ).toBe("/stock");
  });

  describe("refresh", () => {
    const expiring = () => ({
      "fsp-access": accessTokenExpiringIn(59),
      "fsp-refresh": "old-refresh",
    });

    it("refreshes a token that expires within 60 s, once, and sets the new cookies on the response and the forwarded request", async () => {
      const res = await proxy(req("/approvals", expiring()));
      expect(isPassThrough(res)).toBe(true);
      const [call] = fake.callsTo("refresh");
      expect(fake.callsTo("refresh")).toHaveLength(1);
      expect(call.url).toBe(
        "http://supabase.test/auth/v1/token?grant_type=refresh_token",
      );
      expect(call.body).toEqual({ refresh_token: "old-refresh" });

      const access = res.cookies.get("fsp-access");
      expect(access?.value).not.toBe(expiring()["fsp-access"]);
      expect(res.cookies.get("fsp-refresh")?.value).toBe("refresh-1");
      const setCookie = res.headers.getSetCookie().join("\n");
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=lax/i);
      expect(setCookie).toMatch(/Max-Age=604800/);

      const forwarded = res.headers.get("x-middleware-request-cookie") ?? "";
      expect(forwarded).toContain(`fsp-access=${access?.value}`);
      expect(forwarded).toContain("fsp-refresh=refresh-1");
      expect(forwarded).not.toContain("old-refresh");
    });

    it("keeps other cookies on the forwarded request", async () => {
      const res = await proxy(
        req("/approvals", { ...expiring(), theme: "dark" }),
      );
      expect(res.headers.get("x-middleware-request-cookie")).toContain(
        "theme=dark",
      );
    });

    it("does not refresh at 61 s", async () => {
      await proxy(
        req("/approvals", {
          "fsp-access": accessTokenExpiringIn(61),
          "fsp-refresh": "r",
        }),
      );
      expect(fake.calls).toEqual([]);
    });

    it("refreshes when only the refresh cookie is left", async () => {
      const res = await proxy(
        req("/approvals", { "fsp-refresh": "old-refresh" }),
      );
      expect(isPassThrough(res)).toBe(true);
      expect(fake.callsTo("refresh")).toHaveLength(1);
    });

    it.each([400, 401, 403])(
      "clears both cookies and redirects to sign-in with return-to when GoTrue answers %i",
      async (status) => {
        fake.on("refresh", { status });
        const res = await proxy(req("/stock?x=1", expiring()));
        expect(res.status).toBe(307);
        expect(res.headers.get("location")).toBe(
          "http://localhost:3000/sign-in?next=%2Fstock%3Fx%3D1",
        );
        for (const name of ["fsp-access", "fsp-refresh"]) {
          expect(res.cookies.get(name)?.value).toBe("");
        }
        expect(res.headers.getSetCookie().join("\n")).toMatch(/Max-Age=0/);
      },
    );

    it.each([
      ["500", { status: 500 }],
      ["502", { status: 502 }],
      ["429", { status: 429 }],
      ["a network error", "network"],
    ] as const)(
      "returns 503, keeps the cookies and does not redirect on %s",
      async (_n, answer) => {
        fake.on("refresh", typeof answer === "string" ? answer : { ...answer });
        const res = await proxy(req("/approvals", expiring()));
        expect(res.status).toBe(503);
        expect(await res.text()).toBe(
          "Sign-in service unavailable. Try again.",
        );
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.getSetCookie()).toEqual([]);
      },
    );

    it("returns 503 when the refresh does not answer in 10 s", async () => {
      vi.useFakeTimers();
      try {
        fake.on("refresh", "hang");
        const result = proxy(req("/approvals", expiring()));
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await result).status).toBe(503);
      } finally {
        vi.useRealTimers();
      }
    });

    it("signs the user out when the access token is expiring and there is no refresh token", async () => {
      const res = await proxy(
        req("/approvals", { "fsp-access": accessTokenExpiringIn(5) }),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/sign-in?next=");
      expect(fake.calls).toEqual([]);
    });

    it("lets two requests refresh at the same time (GoTrue reuse interval)", async () => {
      const [a, b] = await Promise.all([
        proxy(req("/approvals", expiring())),
        proxy(req("/stock", expiring())),
      ]);
      // GoTrue answers the second use of the same refresh token with the same tokens
      expect(isPassThrough(a)).toBe(true);
      expect(isPassThrough(b)).toBe(true);
      expect(a.cookies.get("fsp-access")?.value).toBeTruthy();
      expect(b.cookies.get("fsp-access")?.value).toBeTruthy();
    });

    it("sends only the anon key and the refresh token in the refresh call", async () => {
      await proxy(req("/approvals", expiring()));
      const [call] = fake.callsTo("refresh");
      expect(call.headers.Authorization).toBeUndefined();
    });
  });

  it("never calls the REST API or reads the profile", async () => {
    await proxy(
      req("/approvals", {
        "fsp-access": accessTokenExpiringIn(3600),
        "fsp-refresh": "r",
      }),
    );
    await proxy(
      req("/approvals", {
        "fsp-access": accessTokenExpiringIn(5),
        "fsp-refresh": "r",
      }),
    );
    expect(fake.callsTo("role")).toEqual([]);
    expect(fake.callsTo("user")).toEqual([]);
  });
});

describe("proxy and robots.txt", () => {
  it("lets a visitor with no session read /robots.txt", async () => {
    const res = await proxy(req("/robots.txt"));
    expect(isPassThrough(res)).toBe(true);
    expect(res.status).toBe(200);
  });
});
