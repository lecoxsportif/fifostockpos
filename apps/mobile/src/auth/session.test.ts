import { DifferentUserError, PendingUploadsError } from "../db";
import { registerSignOutBlocker } from "./blockers";
import {
  EXPIRY_MARGIN_SECONDS,
  PROFILE_KEY,
  PROFILE_REFRESH_MIN_INTERVAL_MS,
  SESSION_KEY,
  SIGN_OUT_TIMEOUT_MS,
} from "./constants";
import { MSG } from "./messages";
import { AuthError, type SignOutBlocker } from "./types";
import {
  ACCOUNTS,
  FakeStore,
  T0,
  flush,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "./testing/harness";

const nowSec = () => Math.floor(T0 / 1000);
const offline = () => new AuthError("offline");

async function started(a: Account, tokens = {}): Promise<Env> {
  const env = makeEnv();
  seedStore(env.store, a, { tokens });
  await env.service.start();
  return env;
}

async function signedIn(a: Account): Promise<Env> {
  const env = makeEnv();
  await env.service.start();
  const r = await env.service.signIn(a.email, a.password);
  expect(r).toEqual({ ok: true });
  return env;
}

const unregister: Array<() => void> = [];
const block = (b: SignOutBlocker) => unregister.push(registerSignOutBlocker(b));
afterEach(() => {
  unregister.splice(0).forEach((u) => u());
  jest.useRealTimers();
});

describe("F. session in secure storage", () => {
  it("F1: sign-in writes the two keys in the documented shape and nothing else is written", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    expect(JSON.parse(env.store.data.get(SESSION_KEY)!)).toEqual({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      expiresAt: nowSec() + 3600,
      userId: ACCOUNTS.cashier.id,
      email: ACCOUNTS.cashier.email,
    });
    expect(JSON.parse(env.store.data.get(PROFILE_KEY)!)).toEqual({
      userId: ACCOUNTS.cashier.id,
      role: "cashier",
      active: true,
      cachedAt: T0,
    });
    // The store fake is the only place anything can go: no other store is injectable.
    expect(env.store.writes.sort()).toEqual([PROFILE_KEY, SESSION_KEY]);
  });

  it("F2: restart with a valid session shows signed-in at once with zero client calls", async () => {
    const env = await started(ACCOUNTS.cashier);
    expect(env.service.getState()).toMatchObject({
      status: "signedIn",
      access: "cashier",
    });
    expect(env.client.calls).toBe(0);
  });

  it.each(["cashier", "buyer", "admin"] as const)(
    "F3: offline restart keeps a cached %s signed in, also with an expired token, with no error",
    async (role) => {
      const env = makeEnv();
      seedStore(env.store, ACCOUNTS[role], {
        tokens: { expiresAt: nowSec() - 100 },
      });
      env.client.failAll = offline();
      await env.service.start();
      await env.service.startBackground();
      expect(env.service.getState()).toMatchObject({
        status: "signedIn",
        access: role,
      });
      expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    },
  );

  it("F4: online with an expired token the refresh runs once and its tokens are stored before they are used", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.cashier, {
      tokens: { expiresAt: nowSec() - 100 },
    });
    const setItem = jest.spyOn(env.store, "setItem");
    await env.service.start();
    await env.service.startBackground();
    expect(env.client.refreshSession).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(env.store.data.get(SESSION_KEY)!);
    expect(stored.refreshToken).toBe(`refresh-${ACCOUNTS.cashier.id}-2`);
    const sessionWrite = setItem.mock.calls.findIndex(
      ([k]) => k === SESSION_KEY,
    );
    expect(setItem.mock.invocationCallOrder[sessionWrite]).toBeLessThan(
      env.client.fetchProfile.mock.invocationCallOrder[0],
    );
    expect(env.client.fetchProfile.mock.calls[0][0]).toBe(stored.accessToken);
    expect(env.service.getState()).toMatchObject({ access: "cashier" });
  });

  it("F5: a token within 60 s of expiry is refreshed by getAccessToken, one valid for 61 s is not", async () => {
    const soon = await started(ACCOUNTS.cashier, {
      expiresAt: nowSec() + EXPIRY_MARGIN_SECONDS,
    });
    await soon.service.session.getAccessToken();
    expect(soon.client.refreshSession).toHaveBeenCalledTimes(1);

    const fine = await started(ACCOUNTS.cashier, {
      expiresAt: nowSec() + EXPIRY_MARGIN_SECONDS + 1,
    });
    await expect(fine.service.session.getAccessToken()).resolves.toBe(
      `access-${ACCOUNTS.cashier.id}-1`,
    );
    expect(fine.client.refreshSession).not.toHaveBeenCalled();
  });

  it("F6: ten concurrent getAccessToken and refresh calls on an expired token make one refreshSession call", async () => {
    const env = await started(ACCOUNTS.cashier, { expiresAt: nowSec() - 5 });
    const s = env.service.session;
    const calls = [
      ...Array.from({ length: 5 }, () => s.getAccessToken()),
      ...Array.from({ length: 5 }, () => s.refresh()),
    ];
    await Promise.all(calls);
    expect(env.client.refreshSession).toHaveBeenCalledTimes(1);
  });

  it("F7: getAccessToken with an expired token and an offline refresh throws, never returning the expired token", async () => {
    const env = await started(ACCOUNTS.cashier, { expiresAt: nowSec() - 5 });
    env.client.failAll = offline();
    await expect(env.service.session.getAccessToken()).rejects.toMatchObject({
      kind: "offline",
    });
  });

  it("F8: a refused refresh ends the session, keeps local data, and shows the notice", async () => {
    const env = await started(ACCOUNTS.cashier, { expiresAt: nowSec() - 5 });
    env.client.failAll = new AuthError("session_ended");
    await env.service.startBackground();
    expect(env.service.getState()).toEqual({
      status: "signedOut",
      notice: "Your session ended. Sign in again.",
    });
    expect(env.store.keys()).toEqual([]);
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
  });

  it.each(["offline", "timeout", "rate_limited", "server"] as const)(
    "F9: a refresh failing %s keeps the session",
    async (kind) => {
      const env = await started(ACCOUNTS.buyer, { expiresAt: nowSec() - 5 });
      env.client.failAll = new AuthError(kind);
      await env.service.startBackground();
      expect(env.service.getState()).toMatchObject({
        status: "signedIn",
        access: "buyer",
      });
      expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    },
  );

  const session = (over: object = {}) =>
    JSON.stringify({
      accessToken: "a",
      refreshToken: "r",
      expiresAt: nowSec() + 3600,
      userId: ACCOUNTS.cashier.id,
      email: "x@y.z",
      ...over,
    });
  const profile = (over: object = {}) =>
    JSON.stringify({
      userId: ACCOUNTS.cashier.id,
      role: "cashier",
      active: true,
      cachedAt: T0,
      ...over,
    });
  const corrupt: Array<[string, (s: FakeStore) => void]> = [
    ["invalid JSON", (s) => s.data.set(SESSION_KEY, "{nope")],
    [
      "a missing field",
      (s) => s.data.set(SESSION_KEY, session({ refreshToken: undefined })),
    ],
    [
      "a userId mismatch",
      (s) => s.data.set(PROFILE_KEY, profile({ userId: "someone-else" })),
    ],
    [
      "an unknown role",
      (s) => s.data.set(PROFILE_KEY, profile({ role: "boss" })),
    ],
    ["getItem throwing", (s) => (s.getFails = true)],
    ["only the session key", (s) => s.data.delete(PROFILE_KEY)],
    ["only the profile key", (s) => s.data.delete(SESSION_KEY)],
  ];
  it.each(corrupt)(
    "F10: corrupt storage (%s) is signed out with no notice and both keys deleted",
    async (_name, damage) => {
      const env = makeEnv();
      env.store.data.set(SESSION_KEY, session());
      env.store.data.set(PROFILE_KEY, profile());
      damage(env.store);
      await env.service.start();
      expect(env.service.getState()).toEqual({
        status: "signedOut",
        notice: null,
      });
      expect(env.store.keys()).toEqual([]);
      expect(env.client.calls).toBe(0);
    },
  );

  it("F11: the AuthSession gives the data layer userId and token, and userId throws when signed out", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    const given = env.layerCreated.mock.calls[0][0];
    expect(given).toBe(env.service.session);
    expect(given.userId).toBe(ACCOUNTS.cashier.id);
    await expect(given.getAccessToken()).resolves.toBe(
      `access-${ACCOUNTS.cashier.id}-1`,
    );
    await env.service.signOut();
    expect(() => given.userId).toThrow();
  });
});

describe("G. role cache and refresh", () => {
  it("G1: sign-in finishes only after the profile is known; an offline profile request stores nothing", async () => {
    const env = makeEnv();
    await env.service.start();
    env.client.fetchProfile.mockRejectedValueOnce(offline());
    const r = await env.service.signIn(
      ACCOUNTS.cashier.email,
      ACCOUNTS.cashier.password,
    );
    expect(r).toEqual({ ok: false, message: MSG.offlineSignIn });
    expect(env.store.writes).toEqual([]);
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
  });

  it("G2: foreground refreshes the profile at most once per 60 s (injected clock)", async () => {
    const env = await started(ACCOUNTS.cashier);
    await env.service.onForeground();
    expect(env.client.fetchProfile).toHaveBeenCalledTimes(1);
    env.clock.ms += PROFILE_REFRESH_MIN_INTERVAL_MS - 1;
    await env.service.onForeground();
    expect(env.client.fetchProfile).toHaveBeenCalledTimes(1);
    env.clock.ms += 1;
    await env.service.onForeground();
    expect(env.client.fetchProfile).toHaveBeenCalledTimes(2);
  });

  it("G3: a cached cashier whose refresh returns buyer ends as buyer and the cache says buyer", async () => {
    const env = await started(ACCOUNTS.cashier);
    env.client.profileOverride = { role: "buyer", active: true };
    await env.service.startBackground();
    expect(env.service.getState()).toMatchObject({ access: "buyer" });
    expect(JSON.parse(env.store.data.get(PROFILE_KEY)!).role).toBe("buyer");
  });

  it("G4: a refresh returning active:false ends on No access", async () => {
    const env = await started(ACCOUNTS.cashier);
    env.client.profileOverride = { role: "cashier", active: false };
    await env.service.startBackground();
    expect(env.service.getState()).toMatchObject({ access: "none" });
  });

  it("G5: a No access user whose refresh returns cashier gets the cashier home, and connect runs once", async () => {
    const env = await started(ACCOUNTS.inactive);
    expect(env.service.getState()).toMatchObject({ access: "none" });
    env.client.profileOverride = { role: "cashier", active: true };
    await expect(env.service.refreshProfile()).resolves.toBe("updated");
    expect(env.service.getState()).toMatchObject({ access: "cashier" });
    expect(env.layer.connect).toHaveBeenCalledTimes(1);
  });

  it("G6: the same profile changes no state object (no navigation, no flicker)", async () => {
    const env = await started(ACCOUNTS.cashier);
    const before = env.service.getState();
    const listener = jest.fn();
    env.service.subscribe(listener);
    await expect(env.service.refreshProfile()).resolves.toBe("unchanged");
    expect(env.service.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("G7: a refresh failing offline leaves cache and state unchanged, with no message", async () => {
    const env = await started(ACCOUNTS.buyer);
    const before = env.service.getState();
    const cached = env.store.data.get(PROFILE_KEY);
    env.client.failAll = offline();
    await expect(env.service.refreshProfile()).resolves.toBe("offline");
    expect(env.service.getState()).toBe(before);
    expect(env.store.data.get(PROFILE_KEY)).toBe(cached);
  });

  it("G8: a profile request answering 401 twice (one refresh between) ends the session", async () => {
    const env = await started(ACCOUNTS.cashier);
    env.client.fetchProfile.mockRejectedValue(new AuthError("unauthorized"));
    await expect(env.service.refreshProfile()).resolves.toBe("ended");
    expect(env.client.refreshSession).toHaveBeenCalledTimes(1);
    expect(env.client.fetchProfile).toHaveBeenCalledTimes(2);
    expect(env.service.getState()).toEqual({
      status: "signedOut",
      notice: MSG.sessionEnded,
    });
    expect(env.store.keys()).toEqual([]);
  });

  it("G9: a cached profile 30 days old is still used offline", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.cashier, {
      tokens: { expiresAt: nowSec() - 40 * 86400 },
    });
    env.clock.ms += 30 * 86400_000;
    env.client.failAll = offline();
    await env.service.start();
    await env.service.startBackground();
    expect(env.service.getState()).toMatchObject({ access: "cashier" });
  });

  it("G10: a profile row with an unknown role, a null role or no row is No access", async () => {
    for (const row of [
      { role: "manager", active: true },
      { role: null, active: true },
      null,
    ]) {
      const env = makeEnv();
      env.client.accounts = [{ ...ACCOUNTS.cashier, profile: row }];
      await env.service.start();
      await env.service.signIn(
        ACCOUNTS.cashier.email,
        ACCOUNTS.cashier.password,
      );
      expect(env.service.getState()).toMatchObject({
        status: "signedIn",
        access: "none",
      });
      expect(env.layer.connect).not.toHaveBeenCalled();
    }
  });
});

describe("H. sign-out", () => {
  it("H1: with no blocker a cashier with nothing unsent signs out: clearLocalData once with no argument, keys deleted, server told", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    const result = await env.service.signOut();
    expect(result).toEqual({ kind: "done" });
    expect(env.layer.clearLocalData).toHaveBeenCalledTimes(1);
    expect(env.layer.clearLocalData.mock.calls[0]).toEqual([]);
    expect(env.store.keys()).toEqual([]);
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
    expect(env.client.signOut).toHaveBeenCalledWith(
      `access-${ACCOUNTS.cashier.id}-1`,
    );
  });

  it("H2: tapping twice quickly signs out once", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    await Promise.all([env.service.signOut(), env.service.signOut()]);
    expect(env.layer.clearLocalData).toHaveBeenCalledTimes(1);
    expect(env.client.signOut).toHaveBeenCalledTimes(1);
  });

  it("H3: a blocker message stops sign-out before anything else; unregistering allows it", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    const unregisterIt = registerSignOutBlocker(() => "Close your shift first");
    const deleteItem = jest.spyOn(env.store, "deleteItem");
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "blocked",
      message: "Close your shift first",
    });
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
    expect(deleteItem).not.toHaveBeenCalled();
    expect(env.service.getState()).toMatchObject({ status: "signedIn" });
    unregisterIt();
    await expect(env.service.signOut()).resolves.toEqual({ kind: "done" });
  });

  it("H4: with two blockers the first non-null message wins; null and a promise of null allow", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    block(() => null);
    block(async () => "second wins over third");
    block(() => "third");
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "blocked",
      message: "second wins over third",
    });
  });

  it("H5: blockers returning null or a promise of null allow sign-out", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    block(() => null);
    block(async () => null);
    await expect(env.service.signOut()).resolves.toEqual({ kind: "done" });
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("db closed");
      },
    ],
    ["rejects", () => Promise.reject(new Error("db closed"))],
  ])("H6: a blocker that %s blocks (fails closed)", async (_n, blocker) => {
    const env = await signedIn(ACCOUNTS.cashier);
    block(blocker as SignOutBlocker);
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "blocked",
      message: MSG.signOutCheckFailed,
    });
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
    expect(env.store.keys()).toHaveLength(2);
  });

  it("H7: unsent records refuse a cashier with the count, no discard offer, session untouched", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    env.layer.clearLocalData.mockRejectedValueOnce(new PendingUploadsError(3));
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "pending",
      pending: 3,
      canDiscard: false,
    });
    expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    expect(env.service.getState()).toMatchObject({ status: "signedIn" });
    expect(env.client.signOut).not.toHaveBeenCalled();
  });

  it("H8: a cashier can never discard, even when the flag is passed", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    env.layer.clearLocalData.mockRejectedValue(new PendingUploadsError(2));
    await env.service.signOut({ discardPending: true });
    expect(env.layer.clearLocalData).toHaveBeenCalledWith();
    expect(env.layer.clearLocalData).not.toHaveBeenCalledWith({
      discardPending: true,
    });
  });

  it("H9: a buyer is offered discard, and discard clears with discardPending once and signs out", async () => {
    const env = await signedIn(ACCOUNTS.buyer);
    env.layer.clearLocalData.mockRejectedValueOnce(new PendingUploadsError(2));
    await expect(env.service.signOut()).resolves.toMatchObject({
      kind: "pending",
      canDiscard: true,
    });
    await expect(
      env.service.signOut({ discardPending: true }),
    ).resolves.toEqual({ kind: "done" });
    expect(env.layer.clearLocalData).toHaveBeenLastCalledWith({
      discardPending: true,
    });
    expect(env.layer.clearLocalData).toHaveBeenCalledTimes(2);
    expect(env.store.keys()).toEqual([]);
  });

  it("H10: an admin's sign-out and sign-in never touch the data layer", async () => {
    const env = await signedIn(ACCOUNTS.admin);
    await env.service.signOut();
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
    expect(env.layer.connect).not.toHaveBeenCalled();
    expect(env.layerCreated).not.toHaveBeenCalled();
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
  });

  it("H11: another clearLocalData error, or deleteItem throwing, leaves the user signed in", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    env.layer.clearLocalData.mockRejectedValueOnce(new Error("disk"));
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "failed",
      message: MSG.signOutFailed,
    });
    expect(env.service.getState()).toMatchObject({ status: "signedIn" });

    env.store.deleteFails = true;
    await expect(env.service.signOut()).resolves.toEqual({
      kind: "failed",
      message: MSG.signOutFailed,
    });
    expect(env.service.getState()).toMatchObject({ status: "signedIn" });
  });

  it("H12: offline sign-out works whether the server call rejects or never answers", async () => {
    const rejecting = await signedIn(ACCOUNTS.cashier);
    rejecting.client.signOut.mockRejectedValue(offline());
    await expect(rejecting.service.signOut()).resolves.toEqual({
      kind: "done",
    });
    expect(rejecting.store.keys()).toEqual([]);

    jest.useFakeTimers();
    const hanging = await signedIn(ACCOUNTS.buyer);
    hanging.client.signOut.mockReturnValue(new Promise(() => {}));
    await expect(hanging.service.signOut()).resolves.toEqual({ kind: "done" });
    expect(hanging.service.getState()).toMatchObject({ status: "signedOut" });
    jest.advanceTimersByTime(SIGN_OUT_TIMEOUT_MS);
    await flush();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("H13: after a normal sign-out another user signs in and sees none of the first user's data; after session_ended the same user reaches connect again", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    await env.service.signOut();
    // clearLocalData emptied the phone, so the next connect succeeds for another user.
    await env.service.signIn(
      ACCOUNTS.cashier2.email,
      ACCOUNTS.cashier2.password,
    );
    expect(env.layer.connect).toHaveBeenCalledTimes(2);
    expect(env.service.getState()).toMatchObject({
      status: "signedIn",
      userId: ACCOUNTS.cashier2.id,
    });

    const ended = await signedIn(ACCOUNTS.cashier);
    ended.client.failAll = new AuthError("session_ended");
    await ended.service.session.refresh().catch(() => undefined);
    expect(ended.layer.clearLocalData).not.toHaveBeenCalled();
    ended.client.failAll = null;
    await ended.service.signIn(
      ACCOUNTS.cashier.email,
      ACCOUNTS.cashier.password,
    );
    expect(ended.layer.connect).toHaveBeenCalledTimes(2);
  });
});

describe("I. data layer interplay", () => {
  it("I1: sign-in as cashier or buyer calls connect once, before the keys are written", async () => {
    for (const a of [ACCOUNTS.cashier, ACCOUNTS.buyer]) {
      const env = makeEnv();
      await env.service.start();
      const setItem = jest.spyOn(env.store, "setItem");
      await env.service.signIn(a.email, a.password);
      expect(env.layer.connect).toHaveBeenCalledTimes(1);
      expect(env.layer.connect.mock.invocationCallOrder[0]).toBeLessThan(
        setItem.mock.invocationCallOrder[0],
      );
    }
  });

  it("I2: as admin or No access (inactive) connect is not called", async () => {
    for (const a of [ACCOUNTS.admin, ACCOUNTS.inactive]) {
      const env = makeEnv();
      await env.service.start();
      await env.service.signIn(a.email, a.password);
      expect(env.layer.connect).not.toHaveBeenCalled();
    }
  });

  it("I3: startup with a cached cashier or buyer calls connect once with no network; a rejecting connect changes nothing", async () => {
    for (const a of [ACCOUNTS.cashier, ACCOUNTS.buyer]) {
      const env = makeEnv();
      seedStore(env.store, a);
      env.client.failAll = offline();
      env.layer.connect.mockRejectedValue(new Error("db locked"));
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      await env.service.start();
      await env.service.startBackground();
      await flush();
      expect(env.layer.connect).toHaveBeenCalledTimes(1);
      expect(env.service.getState()).toMatchObject({ status: "signedIn" });
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    }
  });

  it("I4: DifferentUserError at sign-in shows the decision text, stores nothing, ends the server session, stays signed out", async () => {
    const env = makeEnv();
    await env.service.start();
    env.layer.connect.mockRejectedValueOnce(new DifferentUserError());
    const r = await env.service.signIn(
      ACCOUNTS.cashier.email,
      ACCOUNTS.cashier.password,
    );
    expect(r).toEqual({ ok: false, message: MSG.differentUser });
    expect(env.store.writes).toEqual([]);
    expect(env.client.signOut).toHaveBeenCalledWith(
      `access-${ACCOUNTS.cashier.id}-1`,
    );
    expect(env.service.getState()).toMatchObject({ status: "signedOut" });
    expect(() => env.service.session.userId).toThrow();
  });

  it("I5: any other connect rejection at sign-in is the generic message", async () => {
    const env = makeEnv();
    await env.service.start();
    env.layer.connect.mockRejectedValueOnce(new Error("boom"));
    const r = await env.service.signIn(
      ACCOUNTS.buyer.email,
      ACCOUNTS.buyer.password,
    );
    expect(r).toEqual({
      ok: false,
      message: "Something went wrong. Try again",
    });
    expect(env.store.writes).toEqual([]);
  });

  it("I6: the data layer is created once and reused across sign-outs", async () => {
    const env = await signedIn(ACCOUNTS.cashier);
    await env.service.signOut();
    await env.service.signIn(ACCOUNTS.buyer.email, ACCOUNTS.buyer.password);
    expect(env.layerCreated).toHaveBeenCalledTimes(1);
  });
});
