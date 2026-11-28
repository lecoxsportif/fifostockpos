import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessTokenExpiringIn,
  installFakeSupabase,
  stubSupabaseEnv,
  TEST_ANON,
  type Answer,
  type FakeSupabase,
} from "../test/fake-supabase";
import { redirectOf, resetStore, store } from "../test/next-mocks";
import { changePassword } from "./actions";

// The server action of the Account page (#71), against the mocked Supabase.

vi.mock(
  "next/headers",
  async () => (await import("../test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../test/next-mocks")).navigationMock,
);

let fake: FakeSupabase;
const TOKEN = accessTokenExpiringIn(3600);
const OLD = "old-password-1";
const NEW = "new-password-1";

beforeEach(() => {
  vi.useFakeTimers();
  stubSupabaseEnv();
  fake = installFakeSupabase();
  resetStore();
  store.cookies.set("fsp-access", TOKEN);
  store.cookies.set("fsp-refresh", "refresh-before");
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

const ok = (over: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: {
    changed: true,
    sessions_ended: true,
    session: {
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      expires_at: 1_900_000_000,
    },
    ...over,
  },
});

const submit = (
  current: string,
  next: string,
  repeat: string = next,
): Promise<Awaited<ReturnType<typeof changePassword>>> =>
  changePassword(
    {},
    form({
      current_password: current,
      new_password: next,
      repeat_password: repeat,
    }),
  );

describe("changePassword: the guard", () => {
  it("is stopped before anything is sent when nobody is signed in", async () => {
    store.cookies.clear();
    expect(await redirectOf(submit(OLD, NEW))).toMatch(/^\/sign-in/);
    expect(fake.callsTo("function")).toEqual([]);
  });

  it("is stopped for a user who is not an Admin", async () => {
    fake.role = "cashier";
    expect(await redirectOf(submit(OLD, NEW))).toBe("/admin-only");
    expect(fake.callsTo("function")).toEqual([]);
  });

  it("is stopped when the access check cannot be answered (fails closed)", async () => {
    fake.on("role", { status: 500 });
    expect(await redirectOf(submit(OLD, NEW))).toBe("/unavailable");
    expect(fake.callsTo("function")).toEqual([]);
  });
});

describe("changePassword: the rules, none of which sends a request", () => {
  it.each([
    ["", NEW, NEW, { currentError: "Enter your current password" }],
    [OLD, "", "", { newError: "Enter a new password" }],
    [OLD, "short", "short", { newError: "Use at least 8 characters" }],
    [OLD, "1234567", "1234567", { newError: "Use at least 8 characters" }],
    [
      OLD,
      NEW,
      "other-password",
      { repeatError: "The two passwords do not match" },
    ],
    [OLD, NEW, "", { repeatError: "The two passwords do not match" }],
    [OLD, OLD, OLD, { newError: "Choose a different password" }],
  ])("current %j, new %j, repeat %j gives %j", async (c, n, r, expected) => {
    expect(await submit(c, n, r)).toEqual(expected);
    expect(fake.callsTo("function")).toEqual([]);
    expect(store.writes).toEqual([]);
  });

  it("a missing field counts as empty", async () => {
    expect(await changePassword({}, new FormData())).toEqual({
      currentError: "Enter your current password",
      newError: "Enter a new password",
    });
  });
});

describe("changePassword: the request", () => {
  it("posts both passwords to the change-password function with the user's own token", async () => {
    fake.on("function", ok());
    await submit(OLD, NEW);
    const [call] = fake.callsTo("function");
    expect(call.url).toBe("http://supabase.test/functions/v1/change-password");
    expect(call.method).toBe("POST");
    expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(call.headers.apikey).toBe(TEST_ANON);
    // The body carries only the two passwords: no user id, no e-mail.
    expect(call.body).toEqual({ current_password: OLD, new_password: NEW });
  });

  it("success: Password changed, the cookies hold the new tokens, nothing else is returned", async () => {
    fake.on("function", ok());
    const state = await submit(OLD, NEW);
    expect(state).toEqual({ done: true });
    expect(store.writes.map((w) => [w.name, w.value])).toEqual([
      ["fsp-access", "new-access-token"],
      ["fsp-refresh", "new-refresh-token"],
    ]);
    for (const w of store.writes)
      expect(w.options).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      });
    const dump = JSON.stringify([state, store.writes]);
    expect(dump).not.toContain(OLD);
    expect(dump).not.toContain(NEW);
  });

  it("success without a fresh session keeps the cookies it has", async () => {
    fake.on("function", ok({ session: null }));
    expect(await submit(OLD, NEW)).toEqual({ done: true });
    expect(store.writes).toEqual([]);
    expect(store.cookies.get("fsp-refresh")).toBe("refresh-before");
  });

  it("a wrong current password: the message is on that field, no cookie changes", async () => {
    fake.on("function", { status: 400, body: { code: "wrong_password" } });
    expect(await submit(OLD, NEW)).toEqual({
      currentError: "Current password is wrong",
    });
    expect(store.writes).toEqual([]);
  });

  it("the server's own weak_password and same_password are shown on the new field", async () => {
    fake.on("function", { status: 400, body: { code: "weak_password" } });
    expect(await submit(OLD, NEW)).toEqual({
      newError: "Use at least 8 characters",
    });
    fake.on("function", { status: 400, body: { code: "same_password" } });
    expect(await submit(OLD, NEW)).toEqual({
      newError: "Choose a different password",
    });
  });

  it("an ended session says so", async () => {
    fake.on("function", { status: 401, body: { code: "unauthorized" } });
    expect(await submit(OLD, NEW)).toEqual({
      formError: "Your session ended. Sign in again.",
    });
    expect(store.writes).toEqual([]);
  });

  it.each([
    ["no answer", "network" as Answer],
    [
      "a server error",
      { status: 500, body: { code: "server_error" } } as Answer,
    ],
    [
      "a forbidden answer",
      { status: 403, body: { code: "forbidden" } } as Answer,
    ],
    ["an answer that is not JSON", { status: 200 } as Answer],
  ])("%s: could not change, nothing changes locally", async (_name, answer) => {
    fake.on("function", answer);
    expect(await submit(OLD, NEW)).toEqual({
      formError: "Could not change the password. Try again.",
    });
    expect(store.writes).toEqual([]);
  });

  it("gives up after the data timeout", async () => {
    fake.on("function", "hang");
    const result = submit(OLD, NEW);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toEqual({
      formError: "Could not change the password. Try again.",
    });
  });

  it("rate limiting is explained", async () => {
    fake.on("function", { status: 429, body: { code: "rate_limited" } });
    expect(await submit(OLD, NEW)).toEqual({
      formError: "Too many attempts. Wait a minute and try again.",
    });
  });
});
