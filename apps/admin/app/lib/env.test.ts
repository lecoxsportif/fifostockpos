import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getEnv } from "./env";

afterEach(() => vi.unstubAllEnvs());

describe("getEnv", () => {
  it("reads the two variables and drops a trailing slash", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321/");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", " anon ");
    expect(getEnv()).toEqual({
      url: "http://127.0.0.1:54321",
      anonKey: "anon",
    });
  });

  it.each(["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"])(
    "names %s when it is missing or blank",
    (name) => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://x.test");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
      vi.stubEnv(name, "");
      expect(() => getEnv()).toThrow(name);
      vi.stubEnv(name, "   ");
      expect(() => getEnv()).toThrow(name);
    },
  );
});

describe("the service key", () => {
  const root = join(__dirname, "..", "..");
  // Tests, the build scanner and the e2e script name the service key on purpose
  const exempt = (rel: string) =>
    /\.test\.(ts|tsx)$/.test(rel) ||
    rel === "scripts/scan-build.mjs" ||
    rel === "scripts/e2e-auth.mjs";

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      if (["node_modules", ".next", "tsconfig.tsbuildinfo"].includes(name))
        return [];
      const full = join(dir, name);
      return statSync(full).isDirectory() ? files(full) : [full];
    });
  }

  it("is not mentioned anywhere in apps/admin outside tests and the two scripts", () => {
    const hits = files(root)
      .map((f) => relative(root, f).replaceAll("\\", "/"))
      .filter((rel) => !exempt(rel))
      .filter((rel) => {
        // Text only: skip images and the like
        const text = readFileSync(join(root, rel), "utf8");
        return /SERVICE_ROLE|sb_secret_/.test(text);
      });
    expect(hits).toEqual([]);
  });
});
