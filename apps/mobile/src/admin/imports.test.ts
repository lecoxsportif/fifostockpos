import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const root = join(__dirname, "..", "..");
const srcFiles = (dir: string) =>
  walk(dir)
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter((f) => !f.includes(join("src", "admin", "testing")))
    .map((f) => ({
      f: relative(root, f).replace(/\\/g, "/"),
      text: readFileSync(f, "utf8"),
    }));

const adminSources = [
  ...srcFiles(join(root, "src", "admin")),
  ...srcFiles(join(root, "app", "(app)", "(admin)")),
];

describe("A. what Admin may import or call", () => {
  it("A3: only src/admin/api.ts calls fetch", () => {
    const offenders = adminSources
      .filter((s) => /\bfetch\s*\(|globalThis\.fetch/.test(s.text))
      .map((s) => s.f);
    expect(offenders).toEqual(["src/admin/api.ts"]);
  });

  it("A3: Admin never touches the data layer or the local database", () => {
    expect(adminSources.length).toBeGreaterThan(10);
    const dbImport =
      /^import\s+(type\s+)?[^;]*?from\s+["']([^"']*\/db(?:\/[^"']*)?)["']/gm;
    for (const s of adminSources) {
      expect(s.text).not.toMatch(/\b(useDataLayer|getDataLayer|SyncHeader)\b/);
      expect(s.text).not.toMatch(/["'][^"']*db\/powersync["']/);
      expect(s.text).not.toMatch(/["']@powersync\/react-native["']/);
      expect(s.text).not.toMatch(/["']@op-engineering\/op-sqlite["']/);
      // Only readConfig from db/config and type-only imports may come from src/db.
      for (const m of s.text.matchAll(dbImport))
        expect(/\/db\/config$/.test(m[2]) || !!m[1]).toBe(true);
    }
  });

  it("A4: no Admin file reads process.env", () => {
    const offenders = adminSources
      .filter((s) => /process\.env/.test(s.text))
      .map((s) => s.f);
    expect(offenders).toEqual([]);
  });

  it("A4: only src/runtime.ts builds the helper", () => {
    const all = [
      ...srcFiles(join(root, "src")),
      ...srcFiles(join(root, "app")),
    ];
    const offenders = all
      .filter((s) => /createAdminApi\s*\(/.test(s.text))
      .map((s) => s.f)
      .sort();
    expect(offenders).toEqual(["src/admin/api.ts", "src/runtime.ts"]);
  });

  it("A1: no navigation or network package that the issue rules out", () => {
    for (const s of adminSources)
      for (const pkg of [
        "react-native-gesture-handler",
        "react-native-reanimated",
        "@react-native-community/netinfo",
        "expo-network",
        "@supabase/supabase-js",
      ])
        expect(s.text).not.toContain(pkg);
  });
});
