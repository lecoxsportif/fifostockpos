import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const root = join(__dirname, "..", "..");
const sources = ["src", "app"]
  .flatMap((d) => walk(join(root, d)))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({
    f: relative(root, f).replace(/\\/g, "/"),
    text: readFileSync(f, "utf8"),
  }));

describe("push notifications: what may be imported or held where (#61)", () => {
  it("only src/notifications/expo.ts imports expo-notifications", () => {
    const offenders = sources
      .filter((s) => /["']expo-notifications["']/.test(s.text))
      .map((s) => s.f);
    expect(offenders).toEqual(["src/notifications/expo.ts"]);
  });

  it("only the lazy loader in runtime.ts loads expo.ts", () => {
    const offenders = sources
      .filter((s) =>
        /["']\.\/notifications\/expo["']|["']\.\/expo["']/.test(s.text),
      )
      .map((s) => s.f);
    expect(offenders).toEqual(["src/runtime.ts"]);
  });

  it("the app holds no push service key or server secret", () => {
    for (const s of sources) {
      expect(s.text).not.toMatch(
        /EXPO_ACCESS_TOKEN|LOW_STOCK_PUSH_SECRET|SERVICE_ROL[E]|service_role|private_key|exp\.host/,
      );
    }
  });

  it("only the Admin REST helper talks to the server: no new fetch call", () => {
    const offenders = sources
      .filter((s) => s.f.startsWith("src/notifications/"))
      .filter((s) => /\bfetch\s*\(|globalThis\.fetch/.test(s.text))
      .map((s) => s.f);
    expect(offenders).toEqual([]);
  });
});
