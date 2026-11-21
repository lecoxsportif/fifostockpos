import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildConfig } from "../../../app.config";

const dir = __dirname;
const mobile = join(dir, "..", "..", "..");
const sources = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ f, text: readFileSync(join(dir, f), "utf8") }));

const importsOf = (text: string, pkg: string) =>
  new RegExp(`(from\\s+|require\\(|import\\()["']${pkg}["']`).test(text);
const only = (pkg: string) =>
  sources.filter((s) => importsOf(s.text, pkg)).map((s) => s.f);

const BANNED_PACKAGES = [
  "expo-image-picker",
  "expo-document-picker",
  "expo-media-library",
  "expo-sharing",
  "expo-share-intent",
  "react-native-image-picker",
  "react-native-document-picker",
  "react-native-image-crop-picker",
  "@react-native-camera-roll/camera-roll",
];
const BANNED_IDENTIFIERS = [
  "launchImageLibraryAsync",
  "getDocumentAsync",
  "MediaLibrary",
  "createAssetAsync",
  "saveToLibraryAsync",
  "scanDocumentAsync",
  "launchScanner",
  "launchModernScanner",
];

describe("no gallery, picker or share-in (source)", () => {
  it("reads the component source files", () => {
    expect(sources.map((s) => s.f)).toEqual(
      expect.arrayContaining([
        "LiveCamera.tsx",
        "compress.ts",
        "constants.ts",
        "index.ts",
        "location.ts",
        "storage.ts",
      ]),
    );
  });

  it("no source file imports or mentions a picker, library or scanner", () => {
    const found = sources.flatMap((s) =>
      [...BANNED_PACKAGES, ...BANNED_IDENTIFIERS]
        .filter((name) => s.text.includes(name))
        .map((name) => `${s.f}: ${name}`),
    );
    expect(found).toEqual([]);
  });
});

describe("what the folder may import", () => {
  it("native packages stay in their one file", () => {
    expect(only("expo-camera")).toEqual(["LiveCamera.tsx"]);
    expect(only("expo-location")).toEqual(["location.ts"]);
    expect(only("expo-image-manipulator")).toEqual(["compress.ts"]);
    expect(only("expo-file-system")).toEqual(["storage.ts"]);
  });

  it("imports nothing app-specific", () => {
    const banned = [
      "[^\"']*/db(/[^\"']*)?",
      "[^\"']*/auth(/[^\"']*)?",
      "@fifostockpos/shared",
      "expo-router",
      "@powersync/[^\"']+",
    ];
    for (const s of sources)
      for (const pkg of banned) expect(importsOf(s.text, pkg)).toBe(false);
  });
});

describe("package.json", () => {
  const pkg = JSON.parse(readFileSync(join(mobile, "package.json"), "utf8"));
  const names = Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
  });

  it("has no picker, media library, share-in or vision-camera package", () => {
    for (const banned of BANNED_PACKAGES) expect(names).not.toContain(banned);
    expect(
      names.filter((n) => n.startsWith("react-native-vision-camera")),
    ).toEqual([]);
  });

  it("declares the three approved packages at the SDK versions", () => {
    expect(pkg.dependencies["expo-location"]).toBe("~58.0.22");
    expect(pkg.dependencies["expo-image-manipulator"]).toBe("~58.0.16");
    expect(pkg.dependencies["expo-file-system"]).toBe("~58.0.13");
  });
});

describe("app.config.ts", () => {
  const raw = readFileSync(join(mobile, "app.config.ts"), "utf8");
  const expo = buildConfig("production");
  const plugins: unknown[] = expo.plugins ?? [];
  const pluginName = (p: unknown) => (Array.isArray(p) ? p[0] : p) as string;

  it("has no intent filters, infoPlist or android permissions anywhere", () => {
    expect(raw).not.toMatch(/intentFilters|infoPlist|permissions:/);
    expect(expo.android?.intentFilters).toBeUndefined();
    expect(expo.ios?.infoPlist).toBeUndefined();
    expect(expo.android?.permissions).toBeUndefined();
  });

  it("has no share plugin and none of the picker plugins", () => {
    const names = plugins.map(pluginName);
    expect(names.filter((n) => /share/i.test(n))).toEqual([]);
    for (const n of [
      "expo-media-library",
      "expo-image-picker",
      "expo-document-picker",
    ])
      expect(names).not.toContain(n);
  });

  it("keeps portrait, the earlier plugins and a foreground-only expo-location entry", () => {
    expect(expo.orientation).toBe("portrait");
    const names = plugins.map(pluginName);
    expect(names).toEqual(
      expect.arrayContaining([
        "expo-router",
        "expo-secure-store",
        "expo-camera",
      ]),
    );
    const location = plugins.find((p) => pluginName(p) === "expo-location") as [
      string,
      Record<string, unknown>,
    ];
    expect(location[1].locationWhenInUsePermission).toEqual(expect.any(String));
    expect(location[1].isAndroidBackgroundLocationEnabled).not.toBe(true);
    expect(location[1].isIosBackgroundLocationEnabled).not.toBe(true);
  });
});
