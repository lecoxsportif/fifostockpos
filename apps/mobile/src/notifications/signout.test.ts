import { SIGN_OUT_TIMEOUT_MS } from "../auth/constants";
import { ACCOUNTS, makeEnv } from "../auth/testing/harness";

// #61: the sign-out of an Admin removes the push token row of this phone, and only that.

async function signedIn(
  account: (typeof ACCOUNTS)[keyof typeof ACCOUNTS],
  onAdminSignOut?: () => Promise<void>,
) {
  const env = makeEnv({ onAdminSignOut });
  await env.service.start();
  expect(await env.service.signIn(account.email, account.password)).toEqual({
    ok: true,
  });
  return env;
}

afterEach(() => jest.useRealTimers());

describe("Admin sign-out and the push token", () => {
  it("calls the hook once, before the session is dropped and before the server is told", async () => {
    const order: string[] = [];
    const hook = jest.fn(async () => {
      order.push(`hook (stored keys: ${env.store.keys().length})`);
    });
    const env = await signedIn(ACCOUNTS.admin, hook);
    env.client.signOut.mockImplementation(async () => {
      order.push("server signOut");
    });
    await expect(env.service.signOut()).resolves.toEqual({ kind: "done" });
    expect(hook).toHaveBeenCalledTimes(1);
    // The session was still stored when the hook ran (it needs the token to call the server).
    expect(order).toEqual(["hook (stored keys: 2)", "server signOut"]);
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
  });

  it.each([
    ["a Cashier", ACCOUNTS.cashier],
    ["a Buyer", ACCOUNTS.buyer],
  ])("does not call the hook for %s", async (_name, account) => {
    const hook = jest.fn(async () => undefined);
    const env = await signedIn(account, hook);
    await env.service.signOut();
    expect(hook).not.toHaveBeenCalled();
  });

  it("a failing hook never blocks the sign-out", async () => {
    const env = await signedIn(ACCOUNTS.admin, async () => {
      throw new Error("offline");
    });
    await expect(env.service.signOut()).resolves.toEqual({ kind: "done" });
    expect(env.store.keys()).toEqual([]);
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
  });

  it("a hook that never answers is given up on after the sign-out timeout", async () => {
    jest.useFakeTimers();
    const env = await signedIn(ACCOUNTS.admin, () => new Promise(() => {}));
    const result = env.service.signOut();
    await jest.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ kind: "done" });
    expect(env.store.keys()).toEqual([]);
  });

  it("an Admin without the hook (a test or older wiring) still signs out", async () => {
    const env = await signedIn(ACCOUNTS.admin);
    await expect(env.service.signOut()).resolves.toEqual({ kind: "done" });
  });
});
