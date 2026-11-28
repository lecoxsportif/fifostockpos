import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { setAdminApiForTests, setAuthServiceForTests } from "../runtime";
import { makeFakeAdminApi } from "../admin/testing/fake-api";
import { AUTH_TIMEOUT_MS } from "./constants";
import { PROFILE_KEY, SESSION_KEY } from "./constants";
import { createGoTrueClient, type Fetcher } from "./gotrue-client";
import { MSG } from "./messages";
import { AuthError } from "./types";
import {
  ACCOUNTS,
  FakeStore,
  flush,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "./testing/harness";

// Self-service password change (#71): the real routes over a service with fakes only.

async function mountSignedIn(a: Account, env: Env = makeEnv(), url = "/") {
  seedStore(env.store, a);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: url });
  return env;
}

beforeEach(() => setAdminApiForTests(makeFakeAdminApi()));
afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
});

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.changeText(screen.getByLabelText(label), value);

async function openScreen(home: string) {
  await screen.findByText(home);
  await press("Change password");
  await screen.findByLabelText("Current password");
}

async function fill(current: string, next: string, repeat: string) {
  await type("Current password", current);
  await type("New password", next);
  await type("Repeat new password", repeat);
}

const homes = [
  ["cashier", "POS home", "/pos/change-password"],
  ["buyer", "Intake home", "/intake/change-password"],
  ["admin", "Admin home", "/admin/change-password"],
] as const;

describe("the button", () => {
  it.each(homes)(
    "is on the %s home and opens the screen",
    async (role, home, path) => {
      await mountSignedIn(ACCOUNTS[role]);
      await screen.findByText(home);
      expect(
        screen.getByRole("button", { name: "Change password" }),
      ).toBeTruthy();
      await press("Change password");
      expect(await screen.findByLabelText("Current password")).toBeTruthy();
      expect(screen).toHavePathname(path);
    },
  );

  it("is not on the No access screen", async () => {
    await mountSignedIn(ACCOUNTS.inactive);
    await screen.findByText("No access");
    expect(
      screen.queryByRole("button", { name: "Change password" }),
    ).toBeNull();
  });
});

describe("the screen", () => {
  it.each(homes)(
    "%s: heading, three secure fields, a button and Back",
    async (role, home) => {
      await mountSignedIn(ACCOUNTS[role]);
      await openScreen(home);
      expect(screen.getAllByText("Change password").length).toBeGreaterThan(0);
      for (const label of [
        "Current password",
        "New password",
        "Repeat new password",
      ])
        expect(screen.getByLabelText(label).props.secureTextEntry).toBe(true);
      expect(
        screen.getByRole("button", { name: "Change password" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
      // No control that would show the typed text.
      expect(screen.queryByRole("button", { name: /show/i })).toBeNull();
      await press("Back");
      expect(await screen.findByText(home)).toBeTruthy();
    },
  );
});

describe("checks before anything is sent", () => {
  const P = ACCOUNTS.cashier.password;
  it.each([
    ["", "New-password-1", "New-password-1", "Enter your current password"],
    [P, "", "", "Enter a new password"],
    [P, "short", "short", "Use at least 8 characters"],
    [P, "1234567", "1234567", "Use at least 8 characters"],
    [P, "New-password-1", "New-password-2", "The two passwords do not match"],
    [P, "New-password-1", "", "The two passwords do not match"],
    [P, P, P, "Choose a different password"],
  ])("current %p, new %p, repeat %p shows %p", async (c, n, r, message) => {
    const env = await mountSignedIn(ACCOUNTS.cashier);
    await openScreen("POS home");
    await fill(c, n, r);
    await press("Change password");
    expect(await screen.findByText(message)).toBeTruthy();
    expect(env.client.changePassword).not.toHaveBeenCalled();
  });

  it("editing a field clears only its own message", async () => {
    await mountSignedIn(ACCOUNTS.cashier);
    await openScreen("POS home");
    await press("Change password");
    expect(await screen.findByText("Enter your current password")).toBeTruthy();
    expect(screen.getByText("Enter a new password")).toBeTruthy();
    await type("Current password", "x");
    expect(screen.queryByText("Enter your current password")).toBeNull();
    expect(screen.getByText("Enter a new password")).toBeTruthy();
  });
});

describe("the change", () => {
  it("a wrong current password: message, fields cleared, the old password still works", async () => {
    const env = await mountSignedIn(ACCOUNTS.cashier);
    await openScreen("POS home");
    await fill("not-the-password", "New-password-1", "New-password-1");
    await press("Change password");
    expect(await screen.findByText("Current password is wrong")).toBeTruthy();
    for (const label of [
      "Current password",
      "New password",
      "Repeat new password",
    ])
      expect(screen.getByLabelText(label).props.value).toBe("");
    const again = await env.client.signInWithPassword(
      ACCOUNTS.cashier.email,
      ACCOUNTS.cashier.password,
    );
    expect(again.userId).toBe(ACCOUNTS.cashier.id);
  });

  it.each(homes)(
    "%s: success shows Password changed, clears the fields, stays signed in; the old password is refused",
    async (role, home) => {
      const a = ACCOUNTS[role];
      const env = await mountSignedIn(a);
      await openScreen(home);
      await fill(a.password, "New-password-1", "New-password-1");
      await press("Change password");
      expect(await screen.findByText("Password changed")).toBeTruthy();
      for (const label of [
        "Current password",
        "New password",
        "Repeat new password",
      ])
        expect(screen.getByLabelText(label).props.value).toBe("");
      expect(env.client.changePassword).toHaveBeenCalledWith(
        expect.any(String),
        a.password,
        "New-password-1",
      );
      // The next sign-in needs the new password.
      await expect(
        env.client.signInWithPassword(a.email, a.password),
      ).rejects.toMatchObject({ kind: "invalid_credentials" });
      await expect(
        env.client.signInWithPassword(a.email, "New-password-1"),
      ).resolves.toMatchObject({ userId: a.id });
      // Still signed in, on the same area.
      expect(env.service.getState()).toMatchObject({
        status: "signedIn",
        userId: a.id,
        access: role,
      });
      await press("Back");
      expect(await screen.findByText(home)).toBeTruthy();
    },
  );

  it("success stores the new tokens (a restart opens signed in, offline) and no password", async () => {
    const a = ACCOUNTS.buyer;
    const env = await mountSignedIn(a);
    await openScreen("Intake home");
    await fill(a.password, "New-password-1", "New-password-1");
    await press("Change password");
    await screen.findByText("Password changed");

    const stored = JSON.parse(env.store.data.get(SESSION_KEY)!);
    expect(stored.accessToken).not.toBe(`access-${a.id}-1`);
    expect(stored.refreshToken).toMatch(/^refresh-.*-2$/);
    expect(stored.userId).toBe(a.id);
    expect(stored.email).toBe(a.email);
    for (const value of env.store.data.values()) {
      expect(value).not.toContain(a.password);
      expect(value).not.toContain("New-password-1");
    }
    expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY].sort());

    // A restart: a new service over the same store, no network at all.
    const second = makeEnv({ store: env.store });
    second.client.failAll = new AuthError("offline");
    await second.service.start();
    expect(second.service.getState()).toMatchObject({
      status: "signedIn",
      userId: a.id,
    });
    expect(second.client.refreshSession).not.toHaveBeenCalled();
  });

  it("every other session ends, this phone's new one stays valid", async () => {
    const a = ACCOUNTS.cashier;
    const env = await mountSignedIn(a);
    await openScreen("POS home");
    await fill(a.password, "New-password-1", "New-password-1");
    await press("Change password");
    await screen.findByText("Password changed");
    // The refresh token issued before the change cannot refresh any more.
    await expect(
      env.client.refreshSession(`refresh-${a.id}-1`),
    ).rejects.toMatchObject({ kind: "session_ended" });
    const stored = JSON.parse(env.store.data.get(SESSION_KEY)!);
    await expect(
      env.client.refreshSession(stored.refreshToken),
    ).resolves.toMatchObject({ userId: a.id });
  });

  it("a server that could not make a fresh session leaves the tokens as they were", async () => {
    const a = ACCOUNTS.cashier;
    const env = makeEnv();
    env.client.changePasswordNoSession = true;
    await mountSignedIn(a, env);
    await openScreen("POS home");
    const before = env.store.data.get(SESSION_KEY);
    await fill(a.password, "New-password-1", "New-password-1");
    await press("Change password");
    expect(await screen.findByText("Password changed")).toBeTruthy();
    expect(env.store.data.get(SESSION_KEY)).toBe(before);
  });

  it("a double tap sends one request and the button is disabled meanwhile", async () => {
    const a = ACCOUNTS.cashier;
    const env = makeEnv();
    await mountSignedIn(a, env);
    await openScreen("POS home");
    let release!: () => void;
    env.client.hold = new Promise((r) => (release = r));
    await fill(a.password, "New-password-1", "New-password-1");
    const button = screen.getByRole("button", { name: "Change password" });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(
      screen.getByRole("button", { name: "Change password" }),
    ).toBeDisabled();
    await act(async () => {
      release();
      await flush(30);
    });
    expect(env.client.changePassword).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Password changed")).toBeTruthy();
  });
});

describe("offline and failures", () => {
  it.each([
    [
      new AuthError("offline"),
      "You need an internet connection to change your password.",
    ],
    [new AuthError("timeout"), "Could not change the password. Try again."],
    [new AuthError("server"), "Could not change the password. Try again."],
  ])(
    "%p shows %p, changes nothing and keeps the fields",
    async (error, message) => {
      const a = ACCOUNTS.cashier;
      const env = makeEnv();
      env.client.changePasswordFails = error;
      await mountSignedIn(a, env);
      await openScreen("POS home");
      const before = [...env.store.data.entries()];
      await fill(a.password, "New-password-1", "New-password-1");
      await press("Change password");
      expect(await screen.findByText(message)).toBeTruthy();
      expect([...env.store.data.entries()]).toEqual(before);
      expect(env.service.getState().status).toBe("signedIn");
      // The old password still works.
      await expect(
        env.client.signInWithPassword(a.email, a.password),
      ).resolves.toMatchObject({ userId: a.id });
      // The rest of the app keeps working: back on the POS home.
      await press("Back");
      expect(await screen.findByText("POS home")).toBeTruthy();
    },
  );

  it("works while there are unsent records and never touches local data", async () => {
    const a = ACCOUNTS.buyer;
    const env = makeEnv();
    env.layer.watchPendingCount.mockImplementation(
      (cb: (n: number) => void) => {
        cb(3);
        return jest.fn();
      },
    );
    await mountSignedIn(a, env);
    await openScreen("Intake home");
    await fill(a.password, "New-password-1", "New-password-1");
    await press("Change password");
    expect(await screen.findByText("Password changed")).toBeTruthy();
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
    expect(env.layerCreated).toHaveBeenCalledTimes(1);
  });
});

describe("the service", () => {
  async function started(a: Account) {
    const env = makeEnv();
    seedStore(env.store, a);
    await env.service.start();
    return env;
  }

  it("refreshes an expired token before the request", async () => {
    const a = ACCOUNTS.cashier;
    const env = makeEnv();
    seedStore(env.store, a, { tokens: { expiresAt: 0 } });
    await env.service.start();
    const r = await env.service.changePassword(a.password, "New-password-1");
    expect(r).toEqual({ ok: true });
    expect(env.client.refreshSession).toHaveBeenCalledTimes(1);
    expect(env.client.changePassword.mock.calls[0][0]).toBe(`access-${a.id}-2`);
  });

  it("an unauthorized answer refreshes once and retries", async () => {
    const a = ACCOUNTS.cashier;
    const env = await started(a);
    const original = env.client.changePassword.getMockImplementation()!;
    env.client.changePassword.mockImplementationOnce(async () => {
      throw new AuthError("unauthorized");
    });
    env.client.changePassword.mockImplementation(original);
    const r = await env.service.changePassword(a.password, "New-password-1");
    expect(r).toEqual({ ok: true });
    expect(env.client.changePassword).toHaveBeenCalledTimes(2);
  });

  it("an unauthorized answer after a refresh ends the session", async () => {
    const a = ACCOUNTS.cashier;
    const env = await started(a);
    env.client.changePassword.mockImplementation(async () => {
      throw new AuthError("unauthorized");
    });
    const r = await env.service.changePassword(a.password, "New-password-1");
    expect(r.ok).toBe(false);
    expect(env.service.getState()).toEqual({
      status: "signedOut",
      notice: MSG.sessionEnded,
    });
  });

  it("is refused when signed out", async () => {
    const env = makeEnv();
    await env.service.start();
    const r = await env.service.changePassword("a", "b");
    expect(r).toEqual({
      ok: false,
      wrongCurrent: false,
      message: MSG.changePasswordFailed,
    });
    expect(env.client.changePassword).not.toHaveBeenCalled();
  });

  it("an unreadable secure store after success asks for a new sign-in", async () => {
    const a = ACCOUNTS.cashier;
    const store = new FakeStore();
    const env = makeEnv({ store });
    seedStore(store, a);
    await env.service.start();
    store.setItem = async () => {
      throw new Error("keystore unavailable");
    };
    const r = await env.service.changePassword(a.password, "New-password-1");
    expect(r).toEqual({ ok: true });
    expect(env.service.getState()).toEqual({
      status: "signedOut",
      notice: MSG.passwordChangedSignIn,
    });
  });

  it("logs nothing", async () => {
    const a = ACCOUNTS.cashier;
    const env = await started(a);
    const spies = (["log", "warn", "error", "info"] as const).map((k) =>
      jest.spyOn(console, k).mockImplementation(() => undefined),
    );
    await env.service.changePassword("wrong-wrong", "New-password-1");
    await env.service.changePassword(a.password, "New-password-1");
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain("New-password-1");
      expect(JSON.stringify(s.mock.calls)).not.toContain(a.password);
      s.mockRestore();
    }
  });
});

describe("the real GoTrue client", () => {
  const URL_ = "http://127.0.0.1:54321";
  type Reply = { status: number; body?: unknown };
  function setup(reply: Reply | Error | "hang") {
    const calls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }> = [];
    const fetch: Fetcher = (url, init) => {
      calls.push({ url, ...init });
      if (reply === "hang")
        return new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("x"))),
        );
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({
        status: reply.status,
        text: async () =>
          reply.body === undefined ? "" : JSON.stringify(reply.body),
      });
    };
    return {
      calls,
      client: createGoTrueClient({
        supabaseUrl: URL_,
        supabaseAnonKey: "anon",
        fetch,
      }),
    };
  }
  const kindOf = (p: Promise<unknown>) =>
    p.then(
      () => "no error",
      (e: unknown) => (e instanceof AuthError ? e.kind : String(e)),
    );

  it("sends the user's own token and both passwords to the function", async () => {
    const { client, calls } = setup({
      status: 200,
      body: {
        changed: true,
        sessions_ended: true,
        session: { access_token: "a2", refresh_token: "r2", expires_at: 99 },
      },
    });
    const out = await client.changePassword("tok", "old-pass-1", "new-pass-1");
    expect(out).toEqual({
      session: { accessToken: "a2", refreshToken: "r2", expiresAt: 99 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${URL_}/functions/v1/change-password`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(calls[0].body!)).toEqual({
      current_password: "old-pass-1",
      new_password: "new-pass-1",
    });
  });

  it("success without a session is { session: null }", async () => {
    const { client } = setup({
      status: 200,
      body: { changed: true, session: null },
    });
    await expect(client.changePassword("t", "a", "b")).resolves.toEqual({
      session: null,
    });
  });

  it.each([
    [{ status: 400, body: { code: "wrong_password" } }, "wrong_password"],
    [{ status: 400, body: { code: "weak_password" } }, "weak_password"],
    [{ status: 400, body: { code: "same_password" } }, "same_password"],
    [{ status: 400, body: { code: "bad_request" } }, "invalid_request"],
    [{ status: 401, body: {} }, "unauthorized"],
    [{ status: 403, body: { code: "forbidden" } }, "banned"],
    [{ status: 429, body: { code: "rate_limited" } }, "rate_limited"],
    [{ status: 500, body: { code: "server_error" } }, "server"],
    [{ status: 200, body: { nope: true } }, "server"],
    [new Error("network"), "offline"],
  ] as const)("%p is %p", async (reply, kind) => {
    const { client } = setup(reply as Reply | Error);
    expect(await kindOf(client.changePassword("t", "a", "b"))).toBe(kind);
  });

  it("no answer in AUTH_TIMEOUT_MS is a timeout", async () => {
    jest.useFakeTimers();
    try {
      const { client } = setup("hang");
      const result = kindOf(client.changePassword("t", "a", "b"));
      await jest.advanceTimersByTimeAsync(AUTH_TIMEOUT_MS + 1);
      expect(await result).toBe("timeout");
    } finally {
      jest.useRealTimers();
    }
  });

  it("an error never carries a password or a token", async () => {
    const { client } = setup({ status: 400, body: { code: "wrong_password" } });
    const err: unknown = await client
      .changePassword("secret-token", "old-pass-1", "new-pass-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toMatch(
      /secret-token|old-pass-1|new-pass-1/,
    );
  });
});
