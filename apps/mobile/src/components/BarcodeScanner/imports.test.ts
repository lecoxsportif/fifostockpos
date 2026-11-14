import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = __dirname;
const sources = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ f, text: readFileSync(join(dir, f), "utf8") }));

const importsOf = (text: string, pkg: string) =>
  new RegExp(`(from\\s+|require\\()["']${pkg}["']`).test(text);

describe("what the scanner folder may import", () => {
  it("only BarcodeScanner.tsx imports expo-camera", () => {
    expect(
      sources.filter((s) => importsOf(s.text, "expo-camera")).map((s) => s.f),
    ).toEqual(["BarcodeScanner.tsx"]);
  });

  it("imports nothing app-specific", () => {
    const banned = [
      "[^\"']*/db(/[^\"']*)?",
      "[^\"']*/auth(/[^\"']*)?",
      "@fifostockpos/shared",
      "expo-router",
      "@powersync/[^\"']+",
      "react-native-vision-camera[^\"']*",
    ];
    for (const s of sources)
      for (const pkg of banned) expect(importsOf(s.text, pkg)).toBe(false);
  });
});
