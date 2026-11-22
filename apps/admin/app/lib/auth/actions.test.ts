import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installFakeSupabase,
  stubSupabaseEnv,
  TEST_ANON,
  type FakeSupabase,
} from "../test/fake-supabase";
import { redirectOf, resetStore, store } from "../test/next-mocks";
import { signIn, signOut } from "./actions";

vi.mock(
  "next/headers",
  async () => (await import("../test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../test/next-mocks")).navigationMock,
);

let fake: FakeSupabase;

beforeEach(() => {
  vi.useFakeTimers();
  stubSupabaseEnv();
  fake = installFakeSupabase();
  resetStore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const start = { email: "" };

describe("signIn", () => {
  it.each([
    [{ email: "", password: "" }, "Enter your email", "Enter your password"],
    [{ email: "", password: "x" }, "Enter your email", undefined],
    [{ email: "a@b.test", password: "" }, undefined, "Enter your password"],
    [{ email: "   ", password: "x" }, "Enter your email", undefined],
  ])("validates %j without calling Supabase", async (fields, e, p) => {
    const state = await signIn(start, form(fields));
    expect(state.emailError).toBe(e);
    expect(state.passwordError).toBe(p);
    expect(state.formError).toBeUndefined();
    expect(fake.calls).toEqual([]);
    expect(store.writes).toEqual([]);
  });

  it("shows one message for wrong credentials, keeps the email and sets no cookie", async () => {
    const state = await signIn(
      start,
      form({ email: "admin@example.test", password: "nope" }),
    );
    expect(state).toEqual({
      email: "admin@example.test",
      formError: "Wrong email or password",
    });
    expect(JSON.stringify(state)).not.toContain("nope");
    expect(store.writes).toEqual([]);
  });

  it.each([
    ["500", { status: 500 }, "Could not sign in. Try again."],
    ["502", { status: 502 }, "Could not sign in. Try again."],
    ["429", { status: 429 }, "Too many attempts. Wait a minute and try again."],
    [
      "a 200 without tokens",
      { status: 200, body: {} },
      "Could not sign in. Try again.",
    ],
  ] as const)(
    "answers a %s with a message and no cookie",
    async (_n, answer, message) => {
      fake.on("password", { ...answer });
      const state = await signIn(
        start,
        form({ email: "admin@example.test", password: "good-pass" }),
      );
      expect(state.formError).toBe(message);
      expect(store.writes).toEqual([]);
    },
  );

  it("answers no reply within 10 s with a message and no cookie", async () => {
    fake.on("password", "hang");
    const result = signIn(
      start,
      form({ email: "admin@example.test", password: "good-pass" }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await result).formError).toBe("Could not sign in. Try again.");
    expect(store.writes).toEqual([]);
  });

  it("answers a network error with a message and no cookie", async () => {
    fake.on("password", "network");
    const state = await signIn(
      start,
      form({ email: "admin@example.test", password: "good-pass" }),
    );
    expect(state.formError).toBe("Could not sign in. Try again.");
    expect(store.writes).toEqual([]);
  });

  it("sets both cookies and goes to /approvals when there is no return-to", async () => {
    const url = await redirectOf(
      signIn(
        start,
        form({ email: "admin@example.test", password: "good-pass" }),
      ),
    );
    expect(url).toBe("/approvals");
    expect(store.writes.map((w) => w.name)).toEqual([
      "fsp-access",
      "fsp-refresh",
    ]);
    expect(store.writes[1].value).toBe("refresh-from-sign-in");
    for (const w of store.writes)
      expect(w.options).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 604800,
      });
    const [call] = fake.callsTo("password");
    expect(call.headers.apikey).toBe(TEST_ANON);
    expect(call.body).toEqual({
      email: "admin@example.test",
      password: "good-pass",
    });
  });

  it("goes to the return-to page", async () => {
    const url = await redirectOf(
      signIn(
        start,
        form({
          email: "admin@example.test",
          password: "good-pass",
          next: "/stock?x=1",
        }),
      ),
    );
    expect(url).toBe("/stock?x=1");
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "/sign-in",
    "/%2F%2Fevil.example",
  ])("ignores a tampered next of %s", async (next) => {
    const url = await redirectOf(
      signIn(
        start,
        form({ email: "admin@example.test", password: "good-pass", next }),
      ),
    );
    expect(url).toBe("/approvals");
  });
});

describe("signOut", () => {
  beforeEach(() => {
    store.cookies.set("fsp-access", "token-of-user-1");
    store.cookies.set("fsp-refresh", "refresh-1");
  });

  it("calls logout with the token, removes both cookies and goes to sign-in", async () => {
    expect(await redirectOf(signOut())).toBe("/sign-in");
    const [call] = fake.callsTo("logout");
    expect(call.url).toBe("http://supabase.test/auth/v1/logout?scope=local");
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe("Bearer token-of-user-1");
    expect(store.writes.map((w) => [w.name, w.options.maxAge])).toEqual([
      ["fsp-access", 0],
      ["fsp-refresh", 0],
    ]);
    expect(store.cookies.size).toBe(0);
  });

  it("still removes the cookies and redirects when logout fails", async () => {
    fake.on("logout", { status: 500 });
    expect(await redirectOf(signOut())).toBe("/sign-in");
    expect(store.cookies.size).toBe(0);
  });

  it("still removes the cookies and redirects when logout fails to connect", async () => {
    fake.on("logout", "network");
    expect(await redirectOf(signOut())).toBe("/sign-in");
    expect(store.cookies.size).toBe(0);
  });

  it("gives up on logout after 5 s", async () => {
    fake.on("logout", "hang");
    const result = redirectOf(signOut());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toBe("/sign-in");
    expect(store.cookies.size).toBe(0);
  });

  it("works with no cookie at all", async () => {
    store.cookies.clear();
    expect(await redirectOf(signOut())).toBe("/sign-in");
    expect(fake.callsTo("logout")).toHaveLength(0);
  });

  it("makes a replayed cookie useless: GoTrue no longer knows the session", async () => {
    await redirectOf(signOut());
    expect(fake.revoked.has("token-of-user-1")).toBe(true);
  });
});
