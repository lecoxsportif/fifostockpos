import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_MAX_AGE_S } from "./constants";
import {
  accessTokenExpiry,
  clearedCookies,
  sessionCookieOptions,
  sessionCookies,
} from "./cookies";
import { jwt } from "../test/fake-supabase";

afterEach(() => vi.unstubAllEnvs());

describe("session cookies", () => {
  it("are httpOnly, SameSite=Lax, Path=/ for seven days", () => {
    expect(SESSION_MAX_AGE_S).toBe(604800);
    vi.stubEnv("NODE_ENV", "development");
    expect(sessionCookieOptions()).toEqual({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: false,
      maxAge: 604800,
    });
  });

  it("are Secure in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(sessionCookieOptions().secure).toBe(true);
  });

  it("are two cookies, written together and cleared together", () => {
    const written = sessionCookies({ accessToken: "a", refreshToken: "r" });
    expect(written.map(([n, v]) => [n, v])).toEqual([
      ["fsp-access", "a"],
      ["fsp-refresh", "r"],
    ]);
    for (const [, , options] of written) expect(options.httpOnly).toBe(true);
    const cleared = clearedCookies();
    expect(cleared.map(([n]) => n)).toEqual(["fsp-access", "fsp-refresh"]);
    for (const [, value, options] of cleared) {
      expect(value).toBe("");
      expect(options.maxAge).toBe(0);
      expect(options.httpOnly).toBe(true);
    }
  });
});

describe("accessTokenExpiry", () => {
  it("reads exp", () => {
    expect(accessTokenExpiry(jwt({ exp: 123 }))).toBe(123);
  });
  it.each([
    "",
    "abc",
    "a.b.c",
    `a.${btoa("{}")}.c`,
    `a.${btoa('{"exp":"x"}')}.c`,
  ])("gives undefined for %s", (token) => {
    expect(accessTokenExpiry(token)).toBeUndefined();
  });
});
