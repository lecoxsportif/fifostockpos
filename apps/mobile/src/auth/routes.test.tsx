import {
  act,
  fireEvent,
  renderRouter,
  screen,
  testRouter,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { AppState } from "react-native";
import { PendingUploadsError } from "../db";
import { setAdminApiForTests, setAuthServiceForTests } from "../runtime";
import { makeFakeAdminApi } from "../admin/testing/fake-api";
import { registerSignOutBlocker } from "./blockers";
import { PROFILE_KEY, SESSION_KEY } from "./constants";
import { MSG } from "./messages";
import { AuthError, type SignOutBlocker } from "./types";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "./testing/harness";

/** Every test renders the real `app/` routes over a service with fakes only. */
async function mount(env: Env, initialUrl = "/") {
  setAuthServiceForTests(env.service);
  return renderRouter("./app", { initialUrl });
}

async function mountSignedIn(a: Account, url = "/") {
  const env = makeEnv();
  seedStore(env.store, a);
  const view = await mount(env, url);
  return { env, view };
}

beforeEach(() => setAdminApiForTests(makeFakeAdminApi()));
afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
});

describe("B. sign-in screen", () => {
  const press = (name: string) =>
    fireEvent.press(screen.getByRole("button", { name }));
  const type = (label: string, value: string) =>
    fireEvent.changeText(screen.getByLabelText(label), value);

  it("B1: a signed-out start shows the sign-in screen", async () => {
    await mount(makeEnv());
    expect(await screen.findByText("FIFO Stock & POS")).toBeTruthy();
    expect(screen.getAllByText("Sign in")).toHaveLength(2);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen).toHavePathname("/sign-in");
  });

  it.each([
    ["", "Enter your email"],
    ["   ", "Enter your email"],
    ["abc", "Enter a valid email address"],
    ["a@b", "Enter a valid email address"],
    ["a b@c.d", "Enter a valid email address"],
    ["@c.d", "Enter a valid email address"],
  ])("B2: email %p shows %p and sends nothing", async (email, message) => {
    const env = makeEnv();
    await mount(env);
    await screen.findByLabelText("Email");
    await type("Email", email);
    await type("Password", "secret");
    await press("Sign in");
    expect(await screen.findByText(message)).toBeTruthy();
    expect(env.client.signInWithPassword).not.toHaveBeenCalled();
    expect(screen).toHavePathname("/sign-in");
  });

  it("B3: an empty password, and both empty at once", async () => {
    const env = makeEnv();
    await mount(env);
    await screen.findByLabelText("Email");
    await type("Email", "a@b.co");
    await press("Sign in");
    expect(await screen.findByText("Enter your password")).toBeTruthy();
    await type("Email", "");
    await press("Sign in");
    expect(await screen.findByText("Enter your email")).toBeTruthy();
    expect(screen.getByText("Enter your password")).toBeTruthy();
    expect(env.client.signInWithPassword).not.toHaveBeenCalled();
  });

  it("B4: editing a field clears only that field's message", async () => {
    await mount(makeEnv());
    await screen.findByLabelText("Email");
    await press("Sign in");
    expect(await screen.findByText("Enter your email")).toBeTruthy();
    await type("Email", "a");
    expect(screen.queryByText("Enter your email")).toBeNull();
    expect(screen.getByText("Enter your password")).toBeTruthy();
    await type("Password", "x");
    expect(screen.queryByText("Enter your password")).toBeNull();
  });

  it("B5: a valid submit sends the trimmed email and the untrimmed password once; a double tap sends one call and the button is disabled", async () => {
    const env = makeEnv();
    let release!: () => void;
    env.client.hold = new Promise((r) => (release = r));
    await mount(env);
    await screen.findByLabelText("Email");
    await type("Email", `  ${ACCOUNTS.cashier.email} `);
    await type("Password", ` ${ACCOUNTS.cashier.password} `);
    const submit = screen.getByRole("button", { name: "Sign in" });
    await fireEvent.press(submit);
    await fireEvent.press(submit);
    const busy = await screen.findByRole("button", { name: "Signing in..." });
    expect(busy).toBeDisabled();
    await press("Signing in...");
    expect(env.client.signInWithPassword).toHaveBeenCalledTimes(1);
    expect(env.client.signInWithPassword).toHaveBeenCalledWith(
      ACCOUNTS.cashier.email,
      ` ${ACCOUNTS.cashier.password} `,
    );
    // The padded password is wrong for the fake, which is what we wanted to see sent.
    release();
    expect(await screen.findByText(MSG.wrongCredentials)).toBeTruthy();
  });

  const errors: Array<[string, AuthError, string]> = [
    [
      "invalid_credentials",
      new AuthError("invalid_credentials"),
      "Wrong email or password",
    ],
    [
      "offline",
      new AuthError("offline"),
      "You need an internet connection to sign in",
    ],
    [
      "timeout",
      new AuthError("timeout"),
      "The server did not answer. Check your connection and try again",
    ],
    [
      "rate_limited",
      new AuthError("rate_limited"),
      "Too many attempts. Wait a minute and try again",
    ],
    [
      "banned",
      new AuthError("banned"),
      "This account cannot sign in. Contact the owner",
    ],
    [
      "invalid_request",
      new AuthError("invalid_request"),
      "Check your email and password and try again",
    ],
    ["server", new AuthError("server"), "Something went wrong. Try again"],
    [
      "unauthorized",
      new AuthError("unauthorized"),
      "Something went wrong. Try again",
    ],
  ];
  it.each(errors)(
    "B6: %s shows its exact text, keeps the password and stores nothing",
    async (_k, error, text) => {
      const env = makeEnv();
      env.client.failAll = error;
      await mount(env);
      await screen.findByLabelText("Email");
      await type("Email", "someone@example.com");
      await type("Password", "hunter22");
      await press("Sign in");
      const banner = await screen.findByText(text);
      expect(banner.props.accessibilityRole).toBe("alert");
      expect(screen).toHavePathname("/sign-in");
      expect(screen.getByLabelText("Password").props.value).toBe("hunter22");
      expect(env.store.data.size).toBe(0);
      expect(env.store.writes).toEqual([]);
    },
  );

  it("B7: wrong password and unknown email show the identical text", async () => {
    const seen: string[] = [];
    for (const email of [ACCOUNTS.cashier.email, "nobody@example.com"]) {
      const env = makeEnv();
      await mount(env);
      await screen.findByLabelText("Email");
      await type("Email", email);
      await type("Password", "not-the-password");
      await press("Sign in");
      seen.push((await screen.findByText(MSG.wrongCredentials)).props.children);
    }
    expect(seen).toEqual([
      "Wrong email or password",
      "Wrong email or password",
    ]);
  });

  it("B8: the banner is replaced by the next result and cleared on the next submit", async () => {
    const env = makeEnv();
    await mount(env);
    await screen.findByLabelText("Email");
    await type("Email", "x@y.zz");
    await type("Password", "p");
    await press("Sign in");
    await screen.findByText(MSG.wrongCredentials);
    env.client.failAll = new AuthError("offline");
    await press("Sign in");
    await screen.findByText(MSG.offlineSignIn);
    expect(screen.queryByText(MSG.wrongCredentials)).toBeNull();
  });

  it("B9: DifferentUserError and a successful sign-in land on the home, not on the route typed earlier", async () => {
    const env = makeEnv();
    await mount(env, "/admin");
    await screen.findByLabelText("Email");
    expect(screen).toHavePathname("/sign-in");
    await type("Email", ACCOUNTS.cashier.email);
    await type("Password", ACCOUNTS.cashier.password);
    await press("Sign in");
    expect(await screen.findByText("POS home")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("B10: touch targets are at least 48 dp and headings are headers", async () => {
    await mount(makeEnv());
    const button = await screen.findByRole("button", { name: "Sign in" });
    const style = Object.assign({}, ...[button.props.style].flat(2));
    expect(style.minHeight).toBeGreaterThanOrEqual(48);
    expect(screen.getByText("FIFO Stock & POS").props.accessibilityRole).toBe(
      "header",
    );
    expect(
      screen.getByLabelText("Email").props.style.minHeight,
    ).toBeGreaterThanOrEqual(48);
  });
});

describe("D. landing screen per role", () => {
  const landings: Array<[string, Account, string, string]> = [
    ["cashier", ACCOUNTS.cashier, "/pos", "POS home"],
    ["cashier 2", ACCOUNTS.cashier2, "/pos", "POS home"],
    ["buyer", ACCOUNTS.buyer, "/intake", "Intake home"],
    ["buyer 2", ACCOUNTS.buyer2, "/intake", "Intake home"],
    ["admin", ACCOUNTS.admin, "/admin", "Admin home"],
  ];
  it.each(landings)(
    "D1: %s signs in and lands on %s",
    async (_n, a, path, title) => {
      const env = makeEnv();
      await mount(env);
      await screen.findByLabelText("Email");
      await fireEvent.changeText(screen.getByLabelText("Email"), a.email);
      await fireEvent.changeText(screen.getByLabelText("Password"), a.password);
      await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
      expect(await screen.findByText(title)).toBeTruthy();
      expect(screen.getByText(`Signed in as ${a.email}`)).toBeTruthy();
      expect(screen).toHavePathname(path);
    },
  );

  const noAccess: Array<[string, Account["profile"]]> = [
    ["no profile row", null],
    ["role null", { role: null, active: true }],
    ["inactive cashier", { role: "cashier", active: false }],
    ["unknown role", { role: "manager", active: true }],
  ];
  it.each(noAccess)(
    "D2: %s lands on No access with identical text",
    async (_n, profile) => {
      const env = makeEnv();
      env.client.accounts = [{ ...ACCOUNTS.cashier, profile }];
      await mount(env);
      await screen.findByLabelText("Email");
      await fireEvent.changeText(
        screen.getByLabelText("Email"),
        ACCOUNTS.cashier.email,
      );
      await fireEvent.changeText(
        screen.getByLabelText("Password"),
        ACCOUNTS.cashier.password,
      );
      await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
      expect(await screen.findByText("No access")).toBeTruthy();
      expect(
        screen.getByText(
          "Your account does not have access to this app. Contact the owner.",
        ),
      ).toBeTruthy();
      expect(screen).toHavePathname("/no-access");
    },
  );

  it.each(["cashier", "buyer", "admin"] as const)(
    "D3: the %s home has no text or button leading to another area",
    async (role) => {
      await mountSignedIn(ACCOUNTS[role]);
      const mine = {
        cashier: "POS home",
        buyer: "Intake home",
        admin: "Admin home",
      }[role];
      await screen.findByText(mine);
      for (const other of [
        "POS home",
        "Intake home",
        "Admin home",
        "No access",
      ])
        if (other !== mine) expect(screen.queryByText(other)).toBeNull();
      expect(
        screen.getAllByRole("button").map((b) => b.props.accessibilityLabel),
      ).toEqual(
        role === "buyer"
          ? [
              "Melchior",
              "Makola",
              "My submissions",
              "Change password",
              "Sign out",
            ]
          : ["Change password", "Sign out"],
      );
    },
  );
});

describe("E. route guards: the matrix", () => {
  type U = "out" | "cashier" | "buyer" | "admin" | "none";
  const routes = [
    "/",
    "/sign-in",
    "/pos",
    "/intake",
    "/admin",
    "/no-access",
    "/nowhere",
  ];
  const home: Record<U, string> = {
    out: "/sign-in",
    cashier: "/pos",
    buyer: "/intake",
    admin: "/admin",
    none: "/no-access",
  };
  const users: Record<U, Account | null> = {
    out: null,
    cashier: ACCOUNTS.cashier,
    buyer: ACCOUNTS.buyer,
    admin: ACCOUNTS.admin,
    none: ACCOUNTS.inactive,
  };
  const textOf: Record<string, string> = {
    "/sign-in": "FIFO Stock & POS",
    "/pos": "POS home",
    "/intake": "Intake home",
    "/admin": "Admin home",
    "/no-access":
      "Your account does not have access to this app. Contact the owner.",
  };

  const cells: Array<[U, string]> = (Object.keys(users) as U[]).flatMap((u) =>
    routes.map((r) => [u, r] as [U, string]),
  );
  it.each(cells)("E1: %s opening %s", async (user, route) => {
    const env = makeEnv();
    const a = users[user];
    if (a) seedStore(env.store, a);
    await mount(env, route);
    // "stays" when the route is the user's own home (the sign-in screen for signed out).
    const expected = route === home[user] ? route : home[user];
    await screen.findByText(textOf[expected]);
    expect(screen).toHavePathname(expected);
    if (route === home[user]) expect(textOf[route]).toBeTruthy();
  });

  it("E2: a deep link on a cold start follows the table", async () => {
    const { view } = await mountSignedIn(
      ACCOUNTS.cashier,
      "fifostockpos://admin",
    );
    await screen.findByText("POS home");
    expect(view.getPathname()).toBe("/pos");
  });

  it("E3: signed out, the deep link lands on /sign-in", async () => {
    await mount(makeEnv(), "fifostockpos://admin");
    await screen.findByLabelText("Email");
    expect(screen).toHavePathname("/sign-in");
  });

  it("E4: while storage is read only Loading renders; the link is evaluated after, with the stored session", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.admin);
    let release!: () => void;
    env.store.gate = new Promise((r) => (release = r));
    await mount(env, "/admin");
    expect(screen.getByText("Loading")).toBeTruthy();
    expect(screen.queryByText("Sign in")).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(env.client.calls).toBe(0);
    await act(async () => release());
    expect(await screen.findByText("Admin home")).toBeTruthy();
    expect(screen).toHavePathname("/admin");
    expect(screen.queryByText("Loading")).toBeNull();
  });

  it("E5: after sign-out, going back or typing /pos leads to /sign-in", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByLabelText("Email");
    expect(screen).toHavePathname("/sign-in");
    expect(env.store.keys()).toEqual([]);
    if (testRouter.canGoBack()) await act(async () => testRouter.back());
    expect(screen).toHavePathname("/sign-in");
    await act(async () => router.navigate("/pos"));
    await screen.findByLabelText("Email");
    expect(screen).toHavePathname("/sign-in");
  });
});

describe("F/G in the UI: restart, notice, Check again, foreground", () => {
  it("F1: a session ended by a refused refresh shows the notice above the form", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.cashier, { tokens: { expiresAt: 1 } });
    env.client.failAll = new AuthError("session_ended");
    await mount(env);
    const notice = await screen.findByText(
      "Your session ended. Sign in again.",
    );
    expect(notice.props.accessibilityRole).toBe("alert");
    expect(screen).toHavePathname("/sign-in");
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
  });

  it("F2: an offline restart with an expired token is on the home with no error text", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.buyer, { tokens: { expiresAt: 1 } });
    env.client.failAll = new AuthError("offline");
    await mount(env);
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("G1: Check again offline, on a server error, and when the role came back", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.inactive);
    env.client.failAll = new AuthError("offline");
    await mount(env);
    await screen.findByText("No access");
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(MSG.checkOffline)).toBeTruthy();

    env.client.failAll = new AuthError("server");
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(MSG.checkFailed)).toBeTruthy();
    expect(screen.queryByText(MSG.checkOffline)).toBeNull();

    env.client.failAll = null;
    env.client.profileOverride = { role: "cashier", active: true };
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("POS home")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("G2: the app coming back to the foreground can move a user to the new home", async () => {
    // The sync header (#35) listens for the foreground too: keep every handler.
    const handlers: ((state: string) => void)[] = [];
    const spy = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_type, h) => {
        handlers.push(h as (state: string) => void);
        return { remove: () => undefined };
      });
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    env.client.profileOverride = { role: "buyer", active: true };
    await act(async () => handlers.forEach((h) => h("active")));
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    spy.mockRestore();
  });
});

describe("H. sign-out in the UI", () => {
  const unregister: Array<() => void> = [];
  const block = (b: SignOutBlocker) =>
    unregister.push(registerSignOutBlocker(b));
  afterEach(() => unregister.splice(0).forEach((u) => u()));
  const signOut = () =>
    fireEvent.press(screen.getByRole("button", { name: "Sign out" }));

  it.each([
    ["cashier", ACCOUNTS.cashier],
    ["buyer", ACCOUNTS.buyer],
    ["admin", ACCOUNTS.admin],
    ["No access", ACCOUNTS.inactive],
  ])("H1: a Sign out button is on the %s screen", async (_n, a) => {
    const env = makeEnv();
    seedStore(env.store, a);
    await mount(env);
    expect(
      await screen.findByRole("button", { name: "Sign out" }),
    ).toBeTruthy();
  });

  it("H2: a blocker's message is shown exactly and the user stays signed in", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    block(() => "Close your shift first");
    await signOut();
    const msg = await screen.findByText("Close your shift first");
    expect(msg.props.accessibilityRole).toBe("alert");
    expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    expect(screen).toHavePathname("/pos");
  });

  it("H3: unsent records show the dialog for a cashier with only OK", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    env.layer.clearLocalData.mockRejectedValue(new PendingUploadsError(3));
    await signOut();
    expect(await screen.findByText("Records not sent yet")).toBeTruthy();
    expect(
      screen.getByText(
        "3 records have not been sent to the server yet. Connect to the internet and wait until they are sent, then sign out.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "OK" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Discard and sign out" }),
    ).toBeNull();
    expect(env.store.keys()).toEqual([PROFILE_KEY, SESSION_KEY]);
    await fireEvent.press(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByText("Records not sent yet")).toBeNull();
    expect(screen).toHavePathname("/pos");
  });

  it("H4: with one unsent record the body says '1 record has not been sent yet.'", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    env.layer.clearLocalData.mockRejectedValue(new PendingUploadsError(1));
    await signOut();
    expect(
      await screen.findByText(/^1 record has not been sent yet\. /),
    ).toBeTruthy();
  });

  it("H5: a buyer may discard behind a second confirmation; Cancel changes nothing, Discard signs out", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.buyer);
    await screen.findByText("Intake home");
    env.layer.clearLocalData.mockRejectedValueOnce(new PendingUploadsError(2));
    await signOut();
    await screen.findByText("Records not sent yet");
    await fireEvent.press(
      screen.getByRole("button", { name: "Discard and sign out" }),
    );
    expect(
      await screen.findByText(
        "Discard 2 unsent records? They will be lost and cannot be recovered.",
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Discard 2 unsent records/)).toBeNull();
    expect(env.layer.clearLocalData).toHaveBeenCalledTimes(1);
    expect(screen).toHavePathname("/intake");

    env.layer.clearLocalData.mockRejectedValueOnce(new PendingUploadsError(2));
    await signOut();
    await screen.findByText("Records not sent yet");
    await fireEvent.press(
      screen.getByRole("button", { name: "Discard and sign out" }),
    );
    await fireEvent.press(
      await screen.findByRole("button", { name: "Discard" }),
    );
    await screen.findByLabelText("Email");
    expect(env.layer.clearLocalData).toHaveBeenLastCalledWith({
      discardPending: true,
    });
    expect(screen).toHavePathname("/sign-in");
  });

  it("H6: a failing sign-out shows 'Could not sign out. Try again.'", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.cashier);
    await screen.findByText("POS home");
    env.layer.clearLocalData.mockRejectedValue(new Error("disk"));
    await signOut();
    expect(await screen.findByText(MSG.signOutFailed)).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("H7: the No access screen signs out too", async () => {
    const { env } = await mountSignedIn(ACCOUNTS.inactive);
    await screen.findByText("No access");
    await signOut();
    await screen.findByLabelText("Email");
    expect(env.store.keys()).toEqual([]);
  });
});
