import { readFileSync } from "node:fs";
import type { ExpoConfig } from "expo/config";
import appConfig, {
  buildConfig,
  EAS_PROJECT_ID,
  UPDATES_URL,
} from "./app.config";

const CASES: [string | undefined, string, string][] = [
  ["development", "FIFO Stock & POS (Dev)", "com.fifostockpos.mobile.dev"],
  ["preview", "FIFO Stock & POS (Preview)", "com.fifostockpos.mobile.preview"],
  ["production", "FIFO Stock & POS", "com.fifostockpos.mobile"],
  [undefined, "FIFO Stock & POS (Dev)", "com.fifostockpos.mobile.dev"],
  ["prod", "FIFO Stock & POS (Dev)", "com.fifostockpos.mobile.dev"],
];

describe("app.config.ts variants", () => {
  it.each(CASES)("%s gives the right name and identifiers", (v, name, id) => {
    const c = buildConfig(v);
    expect(c.name).toBe(name);
    expect(c.android?.package).toBe(id);
    expect(c.ios?.bundleIdentifier).toBe(id);
    expect(c.scheme).toBe("fifostockpos");
    expect(c.slug).toBe("fifostockpos");
    expect(c.orientation).toBe("portrait");
  });

  it("the three packages are distinct", () => {
    const ids = ["development", "preview", "production"].map(
      (v) => buildConfig(v).android?.package,
    );
    expect(new Set(ids).size).toBe(3);
  });

  it("the default export reads APP_VARIANT", () => {
    const before = process.env.APP_VARIANT;
    const run = appConfig as unknown as () => ExpoConfig;
    try {
      process.env.APP_VARIANT = "preview";
      expect(run().android?.package).toBe("com.fifostockpos.mobile.preview");
      delete process.env.APP_VARIANT;
      expect(run().android?.package).toBe("com.fifostockpos.mobile.dev");
    } finally {
      if (before === undefined) delete process.env.APP_VARIANT;
      else process.env.APP_VARIANT = before;
    }
  });

  it.each(["development", "preview", "production"])(
    "%s uses the appVersion runtime policy and the updates url",
    (v) => {
      const c = buildConfig(v);
      expect(c.runtimeVersion).toEqual({ policy: "appVersion" });
      expect(c.updates?.url).toBe(UPDATES_URL);
      expect(UPDATES_URL).toMatch(/^https:\/\/u\.expo\.dev\/[0-9a-f-]{36}$/);
    },
  );

  it("keeps the camera and location permission texts and the off flags", () => {
    const plugins = buildConfig("production").plugins as unknown[];
    const find = (n: string) =>
      (
        plugins.find((p) => Array.isArray(p) && p[0] === n) as [
          string,
          Record<string, unknown>,
        ]
      )[1];
    const camera = find("expo-camera");
    expect(camera.cameraPermission).toEqual(expect.any(String));
    expect(camera.microphonePermission).toBe(false);
    expect(camera.recordAudioAndroid).toBe(false);
    const loc = find("expo-location");
    expect(loc.locationWhenInUsePermission).toEqual(expect.any(String));
    for (const k of [
      "locationAlwaysAndWhenInUsePermission",
      "locationAlwaysPermission",
      "motionUsagePermission",
      "isIosBackgroundLocationEnabled",
      "isAndroidBackgroundLocationEnabled",
      "isAndroidForegroundServiceEnabled",
    ])
      expect(loc[k]).toBe(false);
  });
});

describe("eas.json", () => {
  const eas = JSON.parse(readFileSync(`${__dirname}/eas.json`, "utf8"));
  const raw = JSON.stringify(eas);

  it("defines the three profiles with variant, environment and distribution", () => {
    for (const p of ["development", "preview", "production"]) {
      expect(eas.build[p].env).toEqual({ APP_VARIANT: p });
      expect(eas.build[p].environment).toBe(p);
      expect(eas.build[p].distribution).toBe("internal");
    }
    expect(eas.build.development.developmentClient).toBe(true);
    expect(eas.build.preview.android.buildType).toBe("apk");
    expect(eas.build.production.android.buildType).toBe("apk");
  });

  it("uses separate update channels named like the profile", () => {
    expect(eas.build.preview.channel).toBe("preview");
    expect(eas.build.production.channel).toBe("production");
    expect(eas.build.preview.channel).not.toBe(eas.build.production.channel);
    expect(eas.build.development.channel).toBeUndefined();
  });

  it("manages version codes remotely and leaves node to #95", () => {
    expect(eas.cli.appVersionSource).toBe("remote");
    expect(eas.build.production.autoIncrement).toBe(true);
    for (const p of Object.values<object>(eas.build))
      expect(p).not.toHaveProperty("node");
  });

  it("holds no URL, key or secret", () => {
    expect(raw).not.toMatch(
      /EXPO_PUBLIC|https?:|supabase|powersync|key|token/i,
    );
  });
});

describe("push notifications (#61)", () => {
  const plugins = () => buildConfig("production").plugins as unknown[];

  it("adds the expo-notifications config plugin with the low-stock channel", () => {
    const entry = plugins().find(
      (p) => Array.isArray(p) && p[0] === "expo-notifications",
    ) as [string, Record<string, unknown>];
    expect(entry).toBeDefined();
    expect(entry[1].defaultChannel).toBe("low-stock");
  });

  it("hands the EAS project id to the app, equal to the one in the updates url", () => {
    for (const v of ["development", "preview", "production"]) {
      expect(buildConfig(v).extra?.eas).toEqual({ projectId: EAS_PROJECT_ID });
    }
    expect(UPDATES_URL.endsWith(`/${EAS_PROJECT_ID}`)).toBe(true);
  });

  it("points the Android build at the Firebase file only when EAS provides one", () => {
    const before = process.env.GOOGLE_SERVICES_JSON;
    try {
      delete process.env.GOOGLE_SERVICES_JSON;
      expect(buildConfig("production").android).not.toHaveProperty(
        "googleServicesFile",
      );
      process.env.GOOGLE_SERVICES_JSON = "/eas/google-services.json";
      expect(buildConfig("production").android?.googleServicesFile).toBe(
        "/eas/google-services.json",
      );
    } finally {
      if (before === undefined) delete process.env.GOOGLE_SERVICES_JSON;
      else process.env.GOOGLE_SERVICES_JSON = before;
    }
  });

  it("commits no Firebase file and no key", () => {
    const ignore = readFileSync(`${__dirname}/../../.gitignore`, "utf8");
    expect(ignore).toMatch(/^google-services\.json$/m);
    const source = readFileSync(`${__dirname}/app.config.ts`, "utf8");
    expect(source).not.toMatch(/AIza[0-9A-Za-z_-]{30,}|private_key/);
  });
});
