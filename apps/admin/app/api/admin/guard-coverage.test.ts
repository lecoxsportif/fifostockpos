import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every endpoint runs `guard()` before any data request. The endpoints reach it through
// `handle()` (data/server.ts), which is `guard()` and then the work; this lists every route.ts
// under app/api/admin/ and fails when a handler does not go through it.

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return routes(full);
    return name === "route.ts" ? [full] : [];
  });
}

const FILES = routes(__dirname);
const METHOD = /export (?:async )?function (GET|POST|PATCH|PUT|DELETE)\b/g;

describe("every endpoint under app/api/admin", () => {
  it("is found", () => {
    expect(FILES.length).toBeGreaterThan(20);
  });

  it.each(FILES.map((f) => [f.slice(__dirname.length + 1), f] as const))(
    "%s calls guard() (through handle()) in every method",
    (_name, file) => {
      const src = readFileSync(file, "utf8");
      const methods = [...src.matchAll(METHOD)].map((m) => m[1]);
      expect(methods.length).toBeGreaterThan(0);
      // One `handle(` per exported method, and no fetch or direct data call of its own
      expect(src.match(/\bhandle\(/g)?.length ?? 0).toBeGreaterThanOrEqual(
        methods.length,
      );
      expect(src).not.toMatch(
        /\bfetch\(|restCall|functionCall|storageSignCall/,
      );
    },
  );
});

describe("the endpoint helpers", () => {
  it("handle() runs guard() before the work", () => {
    const src = readFileSync(
      join(__dirname, "../../lib/data/server.ts"),
      "utf8",
    );
    expect(src).toMatch(/respond\(await work\(await guard\(\)\)\)/);
  });
});
