import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = __dirname;
const sources = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ f, text: readFileSync(join(dir, f), "utf8") }));

const importsOf = (text: string, pkg: string) =>
  new RegExp(`(from\\s+|require\\()["']${pkg}["']`).test(text);

describe("A. what may be imported or called where", () => {
  it("A1: only secure-store.ts imports expo-secure-store", () => {
    const offenders = sources
      .filter((s) => importsOf(s.text, "expo-secure-store"))
      .map((s) => s.f);
    expect(offenders).toEqual(["secure-store.ts"]);
  });

  it("A2: only gotrue-client.ts calls fetch", () => {
    const offenders = sources
      .filter((s) => /\bfetch\s*\(|globalThis\.fetch/.test(s.text))
      .map((s) => s.f);
    expect(offenders).toEqual(["gotrue-client.ts"]);
  });

  it("A3: src/auth does not import the SDK or src/db/powersync", () => {
    for (const s of sources) {
      expect(s.text).not.toMatch(/["'][^"']*db\/powersync["']/);
      expect(importsOf(s.text, "@powersync/react-native")).toBe(false);
      expect(importsOf(s.text, "@op-engineering/op-sqlite")).toBe(false);
    }
  });

  it("A4: no async storage, supabase-js or netinfo is imported anywhere in auth", () => {
    for (const s of sources)
      for (const pkg of [
        "@react-native-async-storage/async-storage",
        "@supabase/supabase-js",
        "@react-native-community/netinfo",
      ])
        expect(importsOf(s.text, pkg)).toBe(false);
  });
});
