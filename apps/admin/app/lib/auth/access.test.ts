import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installFakeSupabase,
  stubSupabaseEnv,
  TEST_ANON,
  type FakeSupabase,
} from "../test/fake-supabase";
import { redirectOf, resetStore, store } from "../test/next-mocks";
import { getAccess, requireAdmin } from "./access";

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
  store.cookies.set("fsp-access", "token-of-user-1");
  store.cookies.set("fsp-refresh", "refresh-1");
  store.headers.set("x-fsp-path", "/users?tab=x");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("requireAdmin", () => {
  it("lets an active Admin in and returns the token and the email", async () => {
    await expect(requireAdmin()).resolves.toEqual({
      accessToken: "token-of-user-1",
      email: "admin@example.test",
    });
  });

  it("uses the RPC, with the user's token and the anon key", async () => {
    await requireAdmin();
    const [rpc] = fake.callsTo("role");
    expect(rpc.method).toBe("POST");
    expect(rpc.url).toBe("http://supabase.test/rest/v1/rpc/current_app_role");
    expect(rpc.headers.apikey).toBe(TEST_ANON);
    expect(rpc.headers.Authorization).toBe("Bearer token-of-user-1");
  });

  it("sends only the user's own token, never anything else as a bearer", async () => {
    await requireAdmin();
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.headers.Authorization).toBe("Bearer token-of-user-1");
      expect(call.headers.apikey).toBe(TEST_ANON);
    }
  });

  // current_app_role() answers null for no profile, no role and an inactive profile
  it.each([
    ["a cashier", "cashier"],
    ["a buyer", "buyer"],
    ["a user with no role, or an inactive user", null],
  ])("sends %s to /admin-only", async (_name, role) => {
    fake.role = role;
    expect(await redirectOf(requireAdmin())).toBe("/admin-only");
  });

  it("sends a signed-out visitor to sign-in with the return-to path", async () => {
    store.cookies.clear();
    expect(await redirectOf(requireAdmin())).toBe(
      "/sign-in?next=%2Fusers%3Ftab%3Dx",
    );
    expect(fake.calls).toEqual([]);
  });

  it("makes the return-to safe even if the header holds something else", async () => {
    store.cookies.clear();
    store.headers.set("x-fsp-path", "//evil.example");
    expect(await redirectOf(requireAdmin())).toBe("/sign-in?next=%2Fapprovals");
  });

  it("sends a token PostgREST rejects (401) to sign-in", async () => {
    fake.on("role", { status: 401, body: { message: "JWT expired" } });
    expect(await redirectOf(requireAdmin())).toBe(
      "/sign-in?next=%2Fusers%3Ftab%3Dx",
    );
  });

  it("sends a session GoTrue no longer knows to sign-in, even if PostgREST says admin", async () => {
    fake.revoked.add("token-of-user-1");
    expect(await redirectOf(requireAdmin())).toBe(
      "/sign-in?next=%2Fusers%3Ftab%3Dx",
    );
  });

  it("fails closed when PostgREST answers 5xx", async () => {
    fake.on("role", { status: 503 });
    expect(await redirectOf(requireAdmin())).toBe("/unavailable");
  });

  it("fails closed when the check does not answer in 10 s", async () => {
    fake.on("role", "hang");
    const result = redirectOf(requireAdmin());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe("/unavailable");
  });

  it("fails closed on a network error", async () => {
    fake.on("role", "network");
    expect(await redirectOf(requireAdmin())).toBe("/unavailable");
  });

  it("fails closed on an answer it does not understand", async () => {
    fake.on("role", { status: 200, body: { role: "admin" } });
    expect(await redirectOf(requireAdmin())).toBe("/unavailable");
  });

  it("still lets an Admin in when only the email call fails", async () => {
    fake.on("user", { status: 500 });
    await expect(requireAdmin()).resolves.toEqual({
      accessToken: "token-of-user-1",
      email: undefined,
    });
  });

  it("checks again on every request: admin first, then deactivated", async () => {
    await expect(requireAdmin()).resolves.toBeDefined();
    fake.role = null;
    expect(await redirectOf(requireAdmin())).toBe("/admin-only");
    expect(fake.callsTo("role")).toHaveLength(2);
    // Same cookies both times
    for (const call of fake.callsTo("role"))
      expect(call.headers.Authorization).toBe("Bearer token-of-user-1");
  });
});

describe("getAccess", () => {
  it("says what the check found without redirecting", async () => {
    await expect(getAccess()).resolves.toMatchObject({ kind: "admin" });
    fake.role = "cashier";
    await expect(getAccess()).resolves.toEqual({ kind: "not-admin" });
    store.cookies.clear();
    await expect(getAccess()).resolves.toEqual({ kind: "signed-out" });
  });
});
