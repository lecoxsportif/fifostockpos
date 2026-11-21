import { backendLine, hostOf, logBackendOnce } from "./backend-line";
import { readConfig } from "./config";

const KEYS = [
  "EXPO_PUBLIC_SUPABASE_URL",
  "EXPO_PUBLIC_SUPABASE_ANON_KEY",
  "EXPO_PUBLIC_POWERSYNC_URL",
] as const;
const saved = KEYS.map((k) => process.env[k]);
afterEach(() =>
  KEYS.forEach((k, i) => {
    if (saved[i] === undefined) delete process.env[k];
    else process.env[k] = saved[i];
  }),
);

function setEnv(supabase: string, powersync: string, key = "anon-secret") {
  process.env.EXPO_PUBLIC_SUPABASE_URL = supabase;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = key;
  process.env.EXPO_PUBLIC_POWERSYNC_URL = powersync;
}

describe("readConfig", () => {
  it("names a missing variable", () => {
    setEnv("https://a.example", "https://b.example");
    delete process.env.EXPO_PUBLIC_POWERSYNC_URL;
    expect(() => readConfig("production")).toThrow(
      "EXPO_PUBLIC_POWERSYNC_URL is not set",
    );
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    expect(() => readConfig("development")).toThrow(
      "EXPO_PUBLIC_SUPABASE_URL is not set",
    );
  });

  it("allows http in development", () => {
    setEnv("http://10.0.2.2:54321", "http://10.0.2.2:8080");
    expect(readConfig("development").supabaseUrl).toBe("http://10.0.2.2:54321");
  });

  it.each(["preview", "production"])("refuses http in %s", (variant) => {
    setEnv("http://10.0.2.2:54321", "https://b.example");
    expect(() => readConfig(variant)).toThrow(
      /EXPO_PUBLIC_SUPABASE_URL.*https/,
    );
    setEnv("https://a.example", "http://b.example");
    expect(() => readConfig(variant)).toThrow(
      /EXPO_PUBLIC_POWERSYNC_URL.*https/,
    );
    setEnv("not a url", "https://b.example");
    expect(() => readConfig(variant)).toThrow(/https/);
  });

  it.each(["preview", "production"])("accepts https in %s", (variant) => {
    setEnv("https://a.example", "https://b.example");
    expect(readConfig(variant).powersyncUrl).toBe("https://b.example");
  });

  it("treats the Jest build (no variant) as development", () => {
    setEnv("http://10.0.2.2:54321", "http://10.0.2.2:8080");
    expect(() => readConfig()).not.toThrow();
  });
});

describe("backend startup line", () => {
  it("shows host and port for local-stack URLs", () => {
    expect(
      backendLine("development", {
        supabaseUrl: "http://10.0.2.2:54321",
        powersyncUrl: "http://10.0.2.2:8080",
      }),
    ).toBe(
      "[backend] variant=development supabase=10.0.2.2:54321 powersync=10.0.2.2:8080",
    );
  });

  it("shows the host of a hosted URL", () => {
    expect(
      backendLine("preview", {
        supabaseUrl: "https://abc.supabase.co",
        powersyncUrl: "https://i.powersync.example",
      }),
    ).toBe(
      "[backend] variant=preview supabase=abc.supabase.co powersync=i.powersync.example",
    );
  });

  it("drops path, query and credentials", () => {
    expect(hostOf("https://user:pw@host/x?key=abc")).toBe("host");
    const line = backendLine("development", {
      supabaseUrl: "https://user:pw@host/x?key=abc",
      powersyncUrl: "https://h2/p#frag",
    });
    expect(line).not.toMatch(/user|pw|abc|key|frag|\/x/);
  });

  it("gives invalid for an unparsable URL without throwing", () => {
    expect(() => hostOf("not a url")).not.toThrow();
    expect(hostOf("not a url")).toBe("invalid");
    expect(hostOf("")).toBe("invalid");
  });

  it("never contains the anon key", () => {
    setEnv("https://a.example", "https://b.example", "SUPER-ANON-KEY");
    const c = readConfig("production");
    expect(backendLine("production", c)).not.toContain("SUPER-ANON-KEY");
  });

  it("logs once in dev and nothing when __DEV__ is false", () => {
    const cfg = {
      supabaseUrl: "https://a.example",
      powersyncUrl: "https://b.example",
    };
    const log = jest.fn();
    logBackendOnce("development", cfg, log, true);
    expect(log).toHaveBeenCalledTimes(1);
    const off = jest.fn();
    logBackendOnce("production", cfg, off, false);
    expect(off).not.toHaveBeenCalled();
  });

  it("uses the real __DEV__ and console by default", () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => {});
    const g = globalThis as { __DEV__?: boolean };
    const dev = g.__DEV__;
    try {
      g.__DEV__ = false;
      logBackendOnce("production", {
        supabaseUrl: "https://a.example",
        powersyncUrl: "https://b.example",
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      g.__DEV__ = dev;
      spy.mockRestore();
    }
  });
});
