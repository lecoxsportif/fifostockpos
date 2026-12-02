import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { AppState } from "react-native";
import { setAdminApiForTests, setAuthServiceForTests } from "../../runtime";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
} from "../../auth/testing/harness";
import { AdminApiError } from "../api";
import { OFFLINE_MESSAGE } from "../AdminScreen";
import { MIN_PASSWORD_LENGTH } from "../constants";
import { makeFakeAdminApi, type FakeAdminApi } from "../testing/fake-api";
import type { AdminUser } from "./model";

// ---- fake admin-users function --------------------------------------------

const ME = ACCOUNTS.admin.id;
const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const mk = (n: number, o: Partial<AdminUser> = {}): AdminUser => ({
  id: uid(n),
  email: `user${n}@x.com`,
  display_name: null,
  role: "cashier",
  active: true,
  created_at: "2026-11-01T10:00:00Z",
  ...o,
});

const me = (): AdminUser =>
  mk(0, { id: ME, email: "me@x.com", role: "admin", active: true });

const fnError = (status: number, code: string, kind = "server") =>
  new AdminApiError(
    status === 403 ? "forbidden" : (kind as "server"),
    undefined,
    { status, code },
  );

interface Server {
  users: AdminUser[];
  /** Errors for the next calls of an action, in order. */
  errors: Record<string, unknown[]>;
}

function serve(a: FakeAdminApi): Server {
  const server: Server = { users: [], errors: {} };
  a.onFunction("admin-users", (raw) => {
    const body = raw as Record<string, unknown>;
    const action = body.action as string;
    const err = server.errors[action]?.shift();
    if (err) return err as AdminApiError;
    const find = () => server.users.find((u) => u.id === body.id);
    switch (action) {
      case "list": {
        const sorted = [...server.users].sort(
          (x, y) =>
            Number(y.active) - Number(x.active) ||
            x.email.localeCompare(y.email),
        );
        return { body: { users: sorted, self: ME } };
      }
      case "create": {
        const u = mk(server.users.length + 100, {
          email: String(body.email).toLowerCase(),
          role: body.role as AdminUser["role"],
          display_name:
            typeof body.display_name === "string" ? body.display_name : null,
        });
        server.users.push(u);
        return {
          status: 201,
          body: {
            id: u.id,
            email: u.email,
            role: u.role,
            active: true,
            display_name: u.display_name,
          },
        };
      }
      case "set_display_name": {
        const u = find();
        if (!u) return fnError(404, "not_found");
        u.display_name = (body.display_name as string | null) ?? null;
        return { body: { id: u.id, display_name: u.display_name } };
      }
      case "set_role": {
        const u = find();
        if (!u) return fnError(404, "not_found");
        u.role = body.role as AdminUser["role"];
        return { body: { id: u.id, role: u.role, active: u.active } };
      }
      case "set_active": {
        const u = find();
        if (!u) return fnError(404, "not_found");
        u.active = body.active as boolean;
        return { body: { id: u.id, role: u.role, active: u.active } };
      }
      case "reset_password":
        return find() ? { body: { id: body.id } } : fnError(404, "not_found");
      default:
        return fnError(400, "unknown_action");
    }
  });
  return server;
}

// ---- harness ---------------------------------------------------------------

let api: FakeAdminApi;
let server: Server;

beforeEach(() => {
  jest.useFakeTimers();
  api = makeFakeAdminApi({ pending: 0, flags: 0 });
  server = serve(api);
  server.users = [me()];
  setAdminApiForTests(api);
  jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({
    remove: () => {},
  }));
});

afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const settle = () => advance(0);

async function mount(user: Account, url: string) {
  const env = makeEnv();
  seedStore(env.store, user);
  env.client.profileOverride = user.profile;
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: url });
  await settle();
}
const mountList = () => mount(ACCOUNTS.admin, "/admin/users");
const mountNew = () => mount(ACCOUNTS.admin, "/admin/users/new");
const mountUser = (u: AdminUser) =>
  mount(ACCOUNTS.admin, `/admin/users/${u.id}`);

const press = async (name: string) => {
  await fireEvent.press(screen.getByRole("button", { name }));
  await settle();
};
const type = async (label: string, text: string) => {
  await fireEvent.changeText(screen.getByLabelText(label), text);
  await settle();
};
const value = (label: string) => screen.getByLabelText(label).props.value;
const isDisabled = (name: string) =>
  screen.getByRole("button", { name }).props.accessibilityState.disabled;
const sent = (action: string) =>
  api.functionCalls
    .map((c) => c.body as Record<string, unknown>)
    .filter((b) => b.action === action);
const reasonFor = (text: string | RegExp) => screen.getByText(text);

// ---- A. list ---------------------------------------------------------------

describe("A. list", () => {
  it("A1: renders in AdminScreen, one row per user with email, role, state and You", async () => {
    server.users = [
      me(),
      mk(1, { email: "anna@x.com", role: "buyer" }),
      mk(2, { email: "zed@x.com", role: null }),
      mk(3, { email: "old@x.com", role: "cashier", active: false }),
    ];
    await mountList();
    expect(screen).toHavePathname("/admin/users");
    expect(screen.getByRole("header", { name: "Users" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    const rows = (e: string) =>
      within(screen.getByRole("button", { name: `Open ${e}` }));
    expect(rows("anna@x.com").getByText("Buyer - Active")).toBeTruthy();
    expect(rows("zed@x.com").getByText("No role - Active")).toBeTruthy();
    expect(rows("old@x.com").getByText("Cashier - Inactive")).toBeTruthy();
    expect(rows("me@x.com").getByText("Admin - Active")).toBeTruthy();
    expect(rows("me@x.com").getByText("You")).toBeTruthy();
    expect(rows("anna@x.com").queryByText("You")).toBeNull();
    expect(screen.getAllByText("You")).toHaveLength(1);
  });

  it("A1: rows keep the order the function sent (active first, then email)", async () => {
    server.users = [
      mk(1, { email: "b@x.com", active: false }),
      mk(2, { email: "z@x.com" }),
      mk(3, { email: "a@x.com" }),
    ];
    await mountList();
    const order = screen
      .getAllByRole("button")
      .map((b) => b.props.accessibilityLabel as string)
      .filter((l) => l.startsWith("Open "));
    expect(order).toEqual(["Open a@x.com", "Open z@x.com", "Open b@x.com"]);
  });

  it("A2: a failed load shows a message and Try again, never an old list", async () => {
    server.users = [me(), mk(1, { email: "anna@x.com" })];
    await mountList();
    expect(screen.getByText("anna@x.com")).toBeTruthy();
    server.errors.list = [fnError(500, "server_error")];
    await act(async () => {
      screen.getByTestId("admin-scroll").props.refreshControl.props.onRefresh();
    });
    await settle();
    expect(screen.getByText("Could not load the users")).toBeTruthy();
    expect(screen.queryByText("anna@x.com")).toBeNull();
    await press("Try again");
    expect(screen.getByText("anna@x.com")).toBeTruthy();
    expect(screen.queryByText("Could not load the users")).toBeNull();
  });

  it("A3: pull to refresh reloads the list", async () => {
    await mountList();
    expect(sent("list")).toHaveLength(1);
    server.users.push(mk(1, { email: "new@x.com" }));
    await act(async () => {
      screen.getByTestId("admin-scroll").props.refreshControl.props.onRefresh();
    });
    await settle();
    expect(sent("list")).toHaveLength(2);
    expect(screen.getByText("new@x.com")).toBeTruthy();
  });

  it("A4: offline shows the message on the list", async () => {
    await mountList();
    server.errors.list = [new AdminApiError("offline")];
    await act(async () => {
      screen.getByTestId("admin-scroll").props.refreshControl.props.onRefresh();
    });
    await settle();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New user" })).toBeNull();
  });

  it("A5: a row opens the user screen", async () => {
    const u = mk(1, { email: "anna@x.com" });
    server.users = [me(), u];
    await mountList();
    await press("Open anna@x.com");
    expect(screen).toHavePathname(`/admin/users/${u.id}`);
  });
});

// ---- B. new user -----------------------------------------------------------

describe("B. new user", () => {
  it("B1: New user opens the form with nothing chosen and the password hidden", async () => {
    await mountList();
    await press("New user");
    expect(screen).toHavePathname("/admin/users/new");
    expect(screen.getByRole("header", { name: "New user" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(value("Email")).toBe("");
    expect(
      screen.getByLabelText("Temporary password").props.secureTextEntry,
    ).toBe(true);
    for (const r of ["Admin", "Buyer", "Cashier"])
      expect(screen.getByRole("button", { name: r })).toBeTruthy();
    expect(screen.queryByText(/\(chosen\)/)).toBeNull();
    await press("Show password");
    expect(
      screen.getByLabelText("Temporary password").props.secureTextEntry,
    ).toBe(false);
    await press("Hide password");
    expect(
      screen.getByLabelText("Temporary password").props.secureTextEntry,
    ).toBe(true);
  });

  it("B2: Create is blocked with the reason next to each field and sends nothing", async () => {
    await mountNew();
    await press("Create");
    expect(reasonFor("Enter an email address")).toBeTruthy();
    expect(
      reasonFor(`Use at least ${MIN_PASSWORD_LENGTH} characters`),
    ).toBeTruthy();
    expect(reasonFor("Choose a role")).toBeTruthy();
    await type("Email", "not-an-email");
    expect(reasonFor("Enter a valid email address")).toBeTruthy();
    await type("Temporary password", "x".repeat(MIN_PASSWORD_LENGTH - 1));
    expect(
      reasonFor(`Use at least ${MIN_PASSWORD_LENGTH} characters`),
    ).toBeTruthy();
    expect(sent("create")).toHaveLength(0);
    await type("Email", "a@b.c");
    await type("Temporary password", "x".repeat(MIN_PASSWORD_LENGTH));
    await press("Create");
    expect(reasonFor("Choose a role")).toBeTruthy();
    expect(sent("create")).toHaveLength(0);
  });

  it("B2: the minimum length comes from the constant", () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
  });

  it("B3: a created user: the request, User created, password cleared, user in the list", async () => {
    await mountList();
    await press("New user");
    await type("Email", "  Anna@X.com ");
    await type("Temporary password", "temp-pass-1");
    await press("Buyer");
    await press("Create");
    expect(sent("create")).toEqual([
      {
        action: "create",
        email: "Anna@X.com",
        password: "temp-pass-1",
        role: "buyer",
      },
    ]);
    expect(screen.getByText("User created: anna@x.com, Buyer")).toBeTruthy();
    expect(value("Temporary password")).toBe("");
    await press("Back");
    expect(screen).toHavePathname("/admin/users");
    expect(
      screen.getByRole("button", { name: "Open anna@x.com" }),
    ).toBeTruthy();
  });

  it("B4: a duplicate email shows its message on the field and keeps everything", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Temporary password", "temp-pass-1");
    await press("Cashier");
    server.errors.create = [fnError(409, "email_exists")];
    await press("Create");
    expect(reasonFor("A user with this email already exists")).toBeTruthy();
    expect(value("Email")).toBe("anna@x.com");
    expect(value("Temporary password")).toBe("temp-pass-1");
    expect(screen.getByText("Cashier (chosen)")).toBeTruthy();
  });

  it("B4: another error shows a message at the top and keeps the form", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Temporary password", "temp-pass-1");
    await press("Admin");
    server.errors.create = [fnError(500, "server_error")];
    await press("Create");
    expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
    expect(value("Email")).toBe("anna@x.com");
    expect(value("Temporary password")).toBe("temp-pass-1");
    expect(screen.getByText("Admin (chosen)")).toBeTruthy();
  });

  it("B5: offline replaces the form by the message; the form is as it was on return", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Temporary password", "temp-pass-1");
    await press("Buyer");
    server.errors.create = [new AdminApiError("offline")];
    await press("Create");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(value("Email")).toBe("anna@x.com");
    expect(value("Temporary password")).toBe("temp-pass-1");
    expect(screen.getByText("Buyer (chosen)")).toBeTruthy();
  });

  it("B5: a timeout is reported the same way", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Temporary password", "temp-pass-1");
    await press("Buyer");
    server.errors.create = [new AdminApiError("timeout")];
    await press("Create");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
  });

  it("B6: a double tap on Create sends one request", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Temporary password", "temp-pass-1");
    await press("Buyer");
    let release!: () => void;
    api.hold = new Promise<void>((r) => (release = r));
    const create = screen.getByRole("button", { name: "Create" });
    await fireEvent.press(create);
    await fireEvent.press(create);
    await settle();
    expect(isDisabled("Creating...")).toBe(true);
    release();
    api.hold = null;
    await settle();
    expect(sent("create")).toHaveLength(1);
  });
});

// ---- C. user screen --------------------------------------------------------

const anna = () => mk(1, { email: "anna@x.com", role: "buyer" });

describe("C. user screen and actions", () => {
  it("C1: offers Change role, Reset password and Deactivate for an active user", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    expect(screen.getByText("anna@x.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change role" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset password" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
  });

  it("C1: an inactive user is offered Reactivate", async () => {
    const u = { ...anna(), active: false };
    server.users = [me(), u];
    await mountUser(u);
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });

  it("C1: on the Admin's own user Change role and Deactivate are not offered, with a note; Reset password is", async () => {
    server.users = [me()];
    await mountUser(me());
    expect(screen.queryByRole("button", { name: "Change role" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
    expect(
      screen.getByText(
        "You cannot change your own role or deactivate yourself.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset password" })).toBeTruthy();
  });

  it("C1: an id that is not in the list says the user no longer exists", async () => {
    await mount(ACCOUNTS.admin, `/admin/users/${uid(99)}`);
    expect(screen.getByText("This user no longer exists")).toBeTruthy();
  });

  it("C2: deactivate asks first, names the user, and Cancel sends nothing", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    expect(
      screen.getByText(
        "Deactivate anna@x.com? They will not be able to read data or sync.",
      ),
    ).toBeTruthy();
    expect(sent("set_active")).toHaveLength(0);
    await press("Cancel");
    expect(sent("set_active")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeTruthy();
  });

  it("C3: Deactivate then Confirm sends set_active false and shows Deactivated", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    await press("Confirm");
    expect(sent("set_active")).toEqual([
      { action: "set_active", id: u.id, active: false },
    ]);
    expect(screen.getByText("Deactivated")).toBeTruthy();
    expect(screen.getByText("Buyer - Inactive")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeTruthy();
  });

  it("C3: Reactivate shows Reactivated", async () => {
    const u = { ...anna(), active: false };
    server.users = [me(), u];
    await mountUser(u);
    await press("Reactivate");
    expect(
      screen.getByText(
        "Reactivate anna@x.com? They will be able to read data and sync again.",
      ),
    ).toBeTruthy();
    await press("Confirm");
    expect(sent("set_active")).toEqual([
      { action: "set_active", id: u.id, active: true },
    ]);
    expect(screen.getByText("Reactivated")).toBeTruthy();
  });

  it("C3: Change role offers the other roles, confirms by name and shows Role changed to Buyer", async () => {
    const u = { ...anna(), role: "cashier" as const };
    server.users = [me(), u];
    await mountUser(u);
    await press("Change role");
    expect(screen.queryByRole("button", { name: "Make Cashier" })).toBeNull();
    await press("Make Buyer");
    expect(
      screen.getByText(
        "Change anna@x.com to Buyer? Their access changes at once.",
      ),
    ).toBeTruthy();
    expect(sent("set_role")).toHaveLength(0);
    await press("Confirm");
    expect(sent("set_role")).toEqual([
      { action: "set_role", id: u.id, role: "buyer" },
    ]);
    expect(screen.getByText("Role changed to Buyer")).toBeTruthy();
    expect(screen.getByText("Buyer - Active")).toBeTruthy();
  });

  it("C3: Cancel on a role change sends nothing", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Change role");
    await press("Make Admin");
    await press("Cancel");
    expect(sent("set_role")).toHaveLength(0);
  });

  it("C3: the list shows the new state after a success", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountList();
    await press("Open anna@x.com");
    await press("Deactivate");
    await press("Confirm");
    await press("Back");
    expect(
      within(screen.getByRole("button", { name: "Open anna@x.com" })).getByText(
        "Buyer - Inactive",
      ),
    ).toBeTruthy();
  });

  it("C4: while a request is in flight Confirm is disabled and a double tap sends one request", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    let release!: () => void;
    api.hold = new Promise<void>((r) => (release = r));
    const confirm = screen.getByRole("button", { name: "Confirm" });
    await fireEvent.press(confirm);
    await fireEvent.press(confirm);
    await settle();
    expect(isDisabled("Working...")).toBe(true);
    release();
    api.hold = null;
    await settle();
    expect(sent("set_active")).toHaveLength(1);
  });

  it.each([
    ["last_admin", 409, "The last active Admin cannot be changed"],
    [
      "cannot_modify_self",
      409,
      "You cannot change your own role or deactivate yourself",
    ],
    ["not_found", 404, "This user no longer exists"],
    ["weak_password", 400, "Use at least 8 characters"],
    ["forbidden", 403, "You are not allowed to do this"],
    ["server_error", 500, "Something went wrong. Try again."],
    ["whatever", 418, "Something went wrong. Try again."],
  ])("C5: the code %s shows its message", async (code, status, message) => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    server.errors.set_active = [fnError(status, code)];
    await press("Confirm");
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText("Buyer - Active")).toBeTruthy();
  });

  it("C5: an unauthorized answer shows the generic message", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    server.errors.set_active = [new AdminApiError("unauthorized")];
    await press("Confirm");
    expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
  });

  it("C6: the reset form applies the password rule, confirms, then clears the password", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Reset password");
    expect(
      screen.getByLabelText("New temporary password").props.secureTextEntry,
    ).toBe(true);
    await type("New temporary password", "short");
    await press("Continue");
    expect(
      reasonFor(`Use at least ${MIN_PASSWORD_LENGTH} characters`),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    await type("New temporary password", "long-enough-1");
    await press("Continue");
    expect(
      screen.getByText(
        "Reset the password of anna@x.com? The old password stops working.",
      ),
    ).toBeTruthy();
    expect(sent("reset_password")).toHaveLength(0);
    await press("Confirm");
    expect(sent("reset_password")).toEqual([
      { action: "reset_password", id: u.id, password: "long-enough-1" },
    ]);
    expect(screen.getByText("Password reset")).toBeTruthy();
    await press("Reset password");
    expect(value("New temporary password")).toBe("");
  });

  it("C6: after an error the password is cleared too", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Reset password");
    await type("New temporary password", "long-enough-1");
    await press("Continue");
    server.errors.reset_password = [fnError(404, "not_found")];
    await press("Confirm");
    expect(screen.getByText("This user no longer exists")).toBeTruthy();
    await press("Reset password");
    expect(value("New temporary password")).toBe("");
  });

  it("C6: the Admin can reset their own password", async () => {
    server.users = [me()];
    await mountUser(me());
    await press("Reset password");
    await type("New temporary password", "long-enough-1");
    await press("Continue");
    await press("Confirm");
    expect(sent("reset_password")).toHaveLength(1);
    expect(screen.getByText("Password reset")).toBeTruthy();
  });

  it("C7: offline on an action shows the message; the screen is as it was on return", async () => {
    const u = anna();
    server.users = [me(), u];
    await mountUser(u);
    await press("Change role");
    await press("Make Admin");
    server.errors.set_role = [new AdminApiError("offline")];
    await press("Confirm");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change role" })).toBeNull();
    await advance(5000);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(screen.getByText("anna@x.com")).toBeTruthy();
    expect(screen.getByText("Buyer - Active")).toBeTruthy();
  });

  it.each(["offline", "timeout"] as const)(
    "C7: %s during a password reset keeps the confirmation and the typed password",
    async (kind) => {
      const u = anna();
      server.users = [me(), u];
      await mountUser(u);
      await press("Reset password");
      await type("New temporary password", "long-enough-1");
      await press("Continue");
      server.errors.reset_password = [new AdminApiError(kind)];
      await press("Confirm");
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(
        screen.getByText(
          "Reset the password of anna@x.com? The old password stops working.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText("Something went wrong. Try again.")).toBeNull();
      await press("Cancel");
      expect(value("New temporary password")).toBe("long-enough-1");
      await press("Continue");
      await press("Confirm");
      expect(sent("reset_password")).toHaveLength(2);
      expect(screen.getByText("Password reset")).toBeTruthy();
    },
  );

  it.each(["offline", "timeout"] as const)(
    "C7: %s during a role change keeps the confirmation",
    async (kind) => {
      const u = anna();
      server.users = [me(), u];
      await mountUser(u);
      await press("Change role");
      await press("Make Admin");
      server.errors.set_role = [new AdminApiError(kind)];
      await press("Confirm");
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(
        screen.getByText(
          "Change anna@x.com to Admin? Their access changes at once.",
        ),
      ).toBeTruthy();
      await press("Confirm");
      expect(sent("set_role")).toHaveLength(2);
      expect(screen.getByText("Role changed to Admin")).toBeTruthy();
    },
  );

  it.each(["offline", "timeout"] as const)(
    "C7: %s during deactivate and reactivate keeps the confirmation",
    async (kind) => {
      const u = anna();
      server.users = [me(), u];
      await mountUser(u);
      await press("Deactivate");
      server.errors.set_active = [new AdminApiError(kind)];
      await press("Confirm");
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(screen.getByText(/^Deactivate anna@x.com\?/)).toBeTruthy();
      await press("Confirm");
      expect(screen.getByText("Deactivated")).toBeTruthy();
      await press("Reactivate");
      server.errors.set_active = [new AdminApiError(kind)];
      await press("Confirm");
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
      await advance(5000);
      expect(screen.getByText(/^Reactivate anna@x.com\?/)).toBeTruthy();
      await press("Confirm");
      expect(screen.getByText("Reactivated")).toBeTruthy();
    },
  );

  it("C5: the last Admin error from the server is shown and the confirmation closes", async () => {
    const u = { ...anna(), role: "admin" as const };
    server.users = [me(), u];
    await mountUser(u);
    await press("Deactivate");
    server.errors.set_active = [fnError(409, "last_admin")];
    await press("Confirm");
    expect(
      screen.getByText("The last active Admin cannot be changed"),
    ).toBeTruthy();
    expect(screen.getByText("Admin - Active")).toBeTruthy();
  });

  it("C7: a failed load of the user shows Try again, and Try again loads it", async () => {
    const u = anna();
    server.users = [me(), u];
    server.errors.list = [fnError(500, "server_error")];
    await mountUser(u);
    expect(screen.getByText("Could not load the user")).toBeTruthy();
    expect(screen.queryByText("anna@x.com")).toBeNull();
    await press("Try again");
    expect(screen.getByText("anna@x.com")).toBeTruthy();
  });
});

// ---- N. names (#168) --------------------------------------------------------

describe("N. names", () => {
  it("N1: the list shows the name with the e-mail; a user without a name shows the e-mail only", async () => {
    server.users = [
      me(),
      mk(1, { email: "kofi@x.com", display_name: "Kofi Mensah" }),
      mk(2, { email: "plain@x.com" }),
    ];
    await mountList();
    const row = within(screen.getByRole("button", { name: "Open kofi@x.com" }));
    expect(row.getByText("Kofi Mensah")).toBeTruthy();
    expect(row.getByText("kofi@x.com")).toBeTruthy();
    const plain = within(
      screen.getByRole("button", { name: "Open plain@x.com" }),
    );
    expect(plain.getByText("plain@x.com")).toBeTruthy();
    expect(plain.queryByText("null")).toBeNull();
  });

  it("N2: the list tolerates a missing or blank display_name", async () => {
    server.users = [
      me(),
      { ...mk(1, { email: "old@x.com" }), display_name: undefined } as never,
      mk(2, { email: "blank@x.com", display_name: "   " }),
    ];
    await mountList();
    expect(screen.getByText("old@x.com")).toBeTruthy();
    expect(screen.getByText("blank@x.com")).toBeTruthy();
  });

  it("N3: a created user with a name: the request, the list and the user screen show it", async () => {
    await mountList();
    await press("New user");
    await type("Email", "anna@x.com");
    await type("Name (optional)", "  Ama O'Neil ");
    await type("Temporary password", "temp-pass-1");
    await press("Buyer");
    await press("Create");
    expect(sent("create")).toEqual([
      {
        action: "create",
        email: "anna@x.com",
        password: "temp-pass-1",
        role: "buyer",
        display_name: "Ama O'Neil",
      },
    ]);
    expect(value("Name (optional)")).toBe("");
    await press("Back");
    const row = within(screen.getByRole("button", { name: "Open anna@x.com" }));
    expect(row.getByText("Ama O'Neil")).toBeTruthy();
    await press("Open anna@x.com");
    expect(screen.getByText("Ama O'Neil")).toBeTruthy();
    expect(value("Name")).toBe("Ama O'Neil");
  });

  it("N4: creating without a name sends no display_name", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Name (optional)", "   ");
    await type("Temporary password", "temp-pass-1");
    await press("Cashier");
    await press("Create");
    expect(sent("create")[0]).not.toHaveProperty("display_name");
  });

  it("N5: a name over 80 characters is blocked before the call, with a message", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Name (optional)", "a".repeat(81));
    await type("Temporary password", "temp-pass-1");
    await press("Cashier");
    await press("Create");
    expect(reasonFor("Use at most 80 characters")).toBeTruthy();
    expect(sent("create")).toHaveLength(0);
    await type("Name (optional)", "a".repeat(80));
    await press("Create");
    expect(sent("create")).toHaveLength(1);
  });

  it("N6: a name with a line break is blocked", async () => {
    await mountNew();
    await type("Email", "anna@x.com");
    await type("Name (optional)", "Ama\nMensah");
    await type("Temporary password", "temp-pass-1");
    await press("Cashier");
    await press("Create");
    expect(
      reasonFor("Remove the line breaks and special characters"),
    ).toBeTruthy();
    expect(sent("create")).toHaveLength(0);
  });

  it("N7: the user screen sets, changes and clears the name (own name included)", async () => {
    const u = mk(1, { email: "anna@x.com" });
    server.users = [me(), u];
    await mountUser(u);
    expect(value("Name")).toBe("");
    await type("Name", "  Ama ");
    await press("Save name");
    expect(sent("set_display_name")).toEqual([
      { action: "set_display_name", id: u.id, display_name: "Ama" },
    ]);
    expect(screen.getByText("Name saved")).toBeTruthy();
    expect(value("Name")).toBe("Ama");
    await type("Name", "Yaw");
    await press("Save name");
    expect(u.display_name).toBe("Yaw");
    await type("Name", "   ");
    await press("Save name");
    expect(sent("set_display_name")[2]).toEqual({
      action: "set_display_name",
      id: u.id,
      display_name: null,
    });
    expect(u.display_name).toBeNull();
    expect(screen.getByText("Name removed")).toBeTruthy();
  });

  it("N8: an Admin can set their own name", async () => {
    await mount(ACCOUNTS.admin, `/admin/users/${ME}`);
    await type("Name", "Efua");
    await press("Save name");
    expect(sent("set_display_name")).toEqual([
      { action: "set_display_name", id: ME, display_name: "Efua" },
    ]);
    expect(screen.getByText("Name saved")).toBeTruthy();
  });

  it("N9: a failed save shows the error in the Alert and the field keeps what was typed", async () => {
    const u = mk(1, { email: "anna@x.com", display_name: "Old" });
    server.users = [me(), u];
    await mountUser(u);
    server.errors.set_display_name = [fnError(500, "server_error")];
    await type("Name", "New name");
    await press("Save name");
    expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
    expect(value("Name")).toBe("New name");
    expect(u.display_name).toBe("Old");
  });

  it("N10: the server's invalid_name is shown", async () => {
    const u = mk(1, { email: "anna@x.com" });
    server.users = [me(), u];
    await mountUser(u);
    server.errors.set_display_name = [fnError(400, "invalid_name")];
    await type("Name", "Ama");
    await press("Save name");
    expect(
      screen.getByText("Use 1 to 80 characters, without line breaks"),
    ).toBeTruthy();
    expect(value("Name")).toBe("Ama");
  });

  it("N11: the client validates before calling", async () => {
    const u = mk(1, { email: "anna@x.com" });
    server.users = [me(), u];
    await mountUser(u);
    await type("Name", "a".repeat(81));
    await press("Save name");
    expect(reasonFor("Use at most 80 characters")).toBeTruthy();
    expect(sent("set_display_name")).toHaveLength(0);
  });
});
