import {
  getPushSource,
  setAuthServiceForTests,
  setPushSourceForTests,
} from "../../runtime";
import { ACCOUNTS, makeEnv, seedStore } from "../../auth/testing/harness";

const KEYS = [
  "EXPO_PUBLIC_SUPABASE_URL",
  "EXPO_PUBLIC_SUPABASE_ANON_KEY",
  "EXPO_PUBLIC_POWERSYNC_URL",
  "EXPO_PUBLIC_REALTIME",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.EXPO_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "anon";
  process.env.EXPO_PUBLIC_POWERSYNC_URL = "http://127.0.0.1:8080";
  delete process.env.EXPO_PUBLIC_REALTIME;
  setPushSourceForTests(undefined);
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  setPushSourceForTests(undefined);
  setAuthServiceForTests(null);
});

async function signedIn(account: keyof typeof ACCOUNTS) {
  const env = makeEnv();
  seedStore(env.store, ACCOUNTS[account]);
  env.client.profileOverride = ACCOUNTS[account].profile;
  setAuthServiceForTests(env.service);
  await env.service.start();
}

describe("getPushSource", () => {
  it("is null when Realtime is switched off", () => {
    process.env.EXPO_PUBLIC_REALTIME = "off";
    expect(getPushSource()).toBeNull();
  });

  it("is null when the backend is not configured", () => {
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    expect(getPushSource()).toBeNull();
  });

  it.each(["buyer", "cashier"] as const)(
    "never opens a socket for a %s",
    async (who) => {
      await signedIn(who);
      const source = getPushSource();
      expect(source).not.toBeNull();
      // The hooks catch this and stay on the poll.
      expect(() => source!.subscribe(() => {})).toThrow();
    },
  );

  it("is the same object each time", async () => {
    await signedIn("admin");
    expect(getPushSource()).toBe(getPushSource());
  });
});
