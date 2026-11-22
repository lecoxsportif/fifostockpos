import { describe, expect, it } from "vitest";
import { safeNext, signInUrl } from "./safe-next";

describe("safeNext", () => {
  const kept = [
    "/users?tab=x",
    "/stock?x=1",
    "/approvals",
    "/",
    "/a".padEnd(512, "b"),
  ];
  it.each(kept)("keeps %s", (value) => {
    expect(safeNext(value)).toBe(value);
  });

  const rejected: [string, unknown][] = [
    ["sign-in", "/sign-in"],
    ["sign-in with a query", "/sign-in?next=/x"],
    ["sign-in with a slash", "/sign-in/"],
    ["encoded sign-in", "/%73ign-in"],
    ["protocol-relative", "//evil.example"],
    ["backslash after the slash", "/\\evil.example"],
    ["backslash later", "/ok\\evil"],
    ["absolute URL", "https://evil.example"],
    ["javascript URL", "javascript:alert(1)"],
    ["encoded double slash", "/%2F%2Fevil.example"],
    ["encoded backslash", "/%5Cevil.example"],
    ["encoded line break", "/ok%0d%0aSet-Cookie:x"],
    ["raw line break", "/ok\r\nSet-Cookie:x"],
    ["control character 127", "/ok\u007f"],
    ["a URL in the query", "/ok?u=http://evil.example"],
    ["bad percent encoding", "/%E0%A4%A"],
    ["empty", ""],
    ["missing", undefined],
    ["null", null],
    ["array", ["/users"]],
    ["too long", "/" + "a".repeat(599)],
    ["513 characters", "/" + "a".repeat(512)],
  ];
  it.each(rejected)("sends %s to /approvals", (_name, value) => {
    expect(safeNext(value)).toBe("/approvals");
  });
});

describe("signInUrl", () => {
  it("encodes the path and query", () => {
    expect(signInUrl("/stock?x=1")).toBe("/sign-in?next=%2Fstock%3Fx%3D1");
  });
});
