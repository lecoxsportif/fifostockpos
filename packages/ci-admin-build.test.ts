import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Keeps the admin dashboard build gate in .github/workflows/ci.yml (#54): the host
// deploys what lands on master, and the required CI check is what stops a failing
// build. Plain text checks, node: built-ins only.

const ci = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

const runLines = ci
  .split(/\r?\n/)
  .map((l) => /^\s*run:\s*(.*?)\s*$/.exec(l)?.[1])
  .filter((l): l is string => l !== undefined);

describe("ci.yml admin dashboard gate", () => {
  it("runs on push and pull_request", () => {
    expect(ci).toMatch(/^on:\s*\r?\n(?:\s+#.*\r?\n)*\s+push:/m);
    expect(ci).toMatch(/^\s+pull_request:/m);
  });

  it("builds the admin dashboard", () => {
    expect(runLines).toContain("pnpm --filter admin build");
  });

  it("scans the admin build output for secrets", () => {
    expect(runLines).toContain("pnpm --filter admin scan:build");
  });

  it("scans after building", () => {
    expect(runLines.indexOf("pnpm --filter admin build")).toBeLessThan(
      runLines.indexOf("pnpm --filter admin scan:build"),
    );
  });

  it("sets no Supabase variable, so CI needs no secret and a fork can pass", () => {
    // The test:db job (#56) runs a local stack and needs no key either
    expect(ci).not.toMatch(/SUPABASE_\w*\s*:|\b(secrets|vars)\./i);
  });

  it("raises the Node heap for the Test step so the mobile suite does not run out of memory (#201)", () => {
    expect(ci).toMatch(
      /- name: Test\s*\r?\n\s+env:\s*\r?\n\s+NODE_OPTIONS: --max-old-space-size=6144\s*\r?\n\s+run: pnpm test\s*\r?\n/,
    );
  });
});
