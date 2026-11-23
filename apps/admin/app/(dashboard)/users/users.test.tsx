import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_TOKEN,
  installBackend,
  newId,
  userRow,
  type Backend,
} from "../../lib/test/backend";
import { TEST_ANON } from "../../lib/test/fake-supabase";
import { resetStore } from "../../lib/test/next-mocks";
import { advance, captureConsole, FAKE, settle } from "../../lib/test/ui";
import { UserDetail } from "./[id]/user-detail";
import { NewUser } from "./new/new-user";
import { UsersView } from "./users-view";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);

const PASSWORD = "Sup3r-secret-pw";
const ANNA = "aaaaaaaa-0000-4000-8000-000000000001";

let backend: Backend;

beforeEach(() => {
  resetStore();
  backend = installBackend();
  vi.useFakeTimers({ toFake: [...FAKE] });
  vi.setSystemTime(new Date("2026-11-22T14:05:09"));
  window.history.replaceState(null, "", "/users");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const live = () => document.querySelector('[aria-live="polite"]')!;
const bodyRows = () =>
  within(screen.getByRole("region", { name: "Users" }))
    .getAllByRole("row")
    .slice(1);
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((c) => c.textContent);

const seedAnna = (over = {}) =>
  backend.users.push(
    userRow({ id: ANNA, email: "anna@x.com", role: "cashier", ...over }),
  );
const seedSelf = () =>
  backend.users.push(
    userRow({ id: backend.selfId, email: "admin@example.test", role: "admin" }),
  );

async function openList() {
  render(<UsersView />);
  await settle();
}

describe("the user list", () => {
  it("calls the list action and shows Email, Role, Status and Created", async () => {
    seedSelf();
    seedAnna({ created_at: "2026-11-01T09:00:00+00:00" });
    backend.users.push(
      userRow({ email: "nobody@x.com", role: null, active: false }),
    );
    await openList();
    expect(backend.functionCalls).toEqual([
      { name: "admin-users", body: { action: "list" } },
    ]);
    const region = screen.getByRole("region", { name: "Users" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent!.replace(/ \(.*\)$/, "")),
    ).toEqual(["Email", "Role", "Status", "Created"]);
    expect(bodyRows().map(cellsOf)).toEqual([
      ["admin@example.test" + "You", "Admin", "Active", "1 Nov 2026, 22:00"],
      ["anna@x.com", "Cashier", "Active", "1 Nov 2026, 22:00"],
      ["nobody@x.com", "No role", "Inactive", "1 Nov 2026, 22:00"],
    ]);
    expect(screen.getByRole("link", { name: "anna@x.com" })).toHaveAttribute(
      "href",
      `/users/${ANNA}`,
    );
    expect(screen.getByRole("link", { name: "New user" })).toHaveAttribute(
      "href",
      "/users/new",
    );
  });

  it("marks only the signed-in Admin's own row with You", async () => {
    seedSelf();
    seedAnna();
    await openList();
    expect(screen.getAllByText("You")).toHaveLength(1);
  });

  it("starts with active users first, then by email", async () => {
    backend.users.push(
      userRow({ email: "z@x.com", active: true }),
      userRow({ email: "a@x.com", active: false }),
      userRow({ email: "b@x.com", active: true }),
    );
    await openList();
    expect(bodyRows().map((r) => cellsOf(r)[0])).toEqual([
      "b@x.com",
      "z@x.com",
      "a@x.com",
    ]);
    expect(
      screen.getByRole("columnheader", { name: /Status/ }),
    ).toHaveAttribute("aria-sort", "ascending");
  });

  it("filters by email text, role and status in the browser, with one request", async () => {
    backend.users.push(
      userRow({ email: "anna@x.com", role: "buyer" }),
      userRow({ email: "Hanna@x.com", role: "cashier", active: false }),
      userRow({ email: "bob@x.com", role: null }),
    );
    await openList();
    const emails = () => bodyRows().map((r) => cellsOf(r)[0]);
    type("Email", "ANNA");
    fireEvent.keyDown(screen.getByLabelText("Email"), { key: "Enter" });
    await settle();
    expect(emails()).toEqual(["anna@x.com", "Hanna@x.com"]);
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "buyer" },
    });
    await settle();
    expect(emails()).toEqual(["anna@x.com"]);
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "inactive" },
    });
    await settle();
    expect(emails()).toEqual(["Hanna@x.com"]);
    await click("Clear filters");
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "none" },
    });
    await settle();
    expect(emails()).toEqual(["bob@x.com"]);
    expect(backend.functionCalls).toHaveLength(1);
  });

  it("says No users yet, and No users match under a filter, with no pager", async () => {
    await openList();
    expect(screen.getByText("No users yet")).toBeInTheDocument();
    backend.users.push(userRow());
    await click("Refresh");
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "inactive" },
    });
    await settle();
    expect(screen.getByText("No users match")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });

  it("says when the list is capped at exactly 200 users", async () => {
    for (let i = 0; i < 200; i++) backend.users.push(userRow());
    await openList();
    expect(
      screen.getByText("Only the first 200 users are shown"),
    ).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 8")).toBeInTheDocument();
  });

  it("does not say it for 199", async () => {
    for (let i = 0; i < 199; i++) backend.users.push(userRow());
    await openList();
    expect(screen.queryByText("Only the first 200 users are shown")).toBeNull();
  });

  it("says Could not load users with Try again, and never keeps a stale list", async () => {
    seedAnna();
    let fail = false;
    backend.override = (call) =>
      fail && call.url.includes("/functions/v1/")
        ? { status: 500, body: { code: "server_error" } }
        : undefined;
    await openList();
    expect(screen.getByText("anna@x.com")).toBeInTheDocument();
    fail = true;
    await click("Refresh");
    expect(screen.queryByText("anna@x.com")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load users");
    fail = false;
    await click("Try again");
    expect(screen.getByText("anna@x.com")).toBeInTheDocument();
  });

  it("shows the session notice on a 401 and keeps the rows", async () => {
    seedAnna();
    await openList();
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status: 401, body: { code: "unauthorized" } }
        : undefined;
    await click("Refresh");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByText("anna@x.com")).toBeInTheDocument();
  });

  it("clears the rows on a 403", async () => {
    seedAnna();
    await openList();
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status: 403, body: { code: "forbidden" } }
        : undefined;
    await click("Refresh");
    expect(screen.queryByText("anna@x.com")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You are not allowed to do this",
    );
  });
});

// ---- new user -----------------------------------------------------------------

const fillNew = (email = "bob@x.com", password = PASSWORD, role = "Buyer") => {
  type("Email", email);
  type("Temporary password", password);
  fireEvent.click(screen.getByLabelText(role));
};

describe("create a user", () => {
  it("has the fields, a hidden password with a show toggle and no role selected", () => {
    render(<NewUser />);
    expect(screen.getByLabelText("Temporary password")).toHaveAttribute(
      "type",
      "password",
    );
    for (const r of ["Admin", "Buyer", "Cashier"])
      expect(screen.getByLabelText(r)).not.toBeChecked();
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(screen.getByLabelText("Temporary password")).toHaveAttribute(
      "type",
      "text",
    );
    expect(
      screen.getByRole("button", { name: "Hide password" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("blocks Create with the reason next to each field and sends nothing", async () => {
    render(<NewUser />);
    await click("Create");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Enter an email address",
      "Use at least 8 characters",
      "Choose a role",
    ]);
    type("Email", "nope");
    type("Temporary password", "1234567");
    await click("Create");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Enter a valid email address",
      "Use at least 8 characters",
      "Choose a role",
    ]);
    expect(backend.functionCalls).toHaveLength(0);
  });

  it("takes the 8 from one constant", async () => {
    const { MIN_PASSWORD_LENGTH } = await import("../../lib/constants");
    expect(MIN_PASSWORD_LENGTH).toBe(8);
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const f of ["lib/users/model.ts", "lib/users/errors.ts"]) {
      const src = readFileSync(join(__dirname, "../..", f), "utf8");
      expect(src).not.toMatch(/\b8\b/);
    }
  });

  it("creates the user, shows User created with the email and role, and clears the password", async () => {
    render(<NewUser />);
    fillNew("Bob@X.com");
    await click("Create");
    expect(backend.functionCalls).toEqual([
      {
        name: "admin-users",
        body: {
          action: "create",
          email: "Bob@X.com",
          password: PASSWORD,
          role: "buyer",
        },
      },
    ]);
    expect(live()).toHaveTextContent("User created: bob@x.com, Buyer");
    expect(screen.getByLabelText("Temporary password")).toHaveValue("");
    expect(backend.users.map((u) => u.email)).toEqual(["bob@x.com"]);
  });

  it("keeps the form, with the password, for a duplicate email", async () => {
    seedAnna();
    render(<NewUser />);
    fillNew("anna@x.com");
    await click("Create");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A user with this email already exists",
    );
    expect(screen.getByLabelText("Email")).toHaveValue("anna@x.com");
    expect(screen.getByLabelText("Temporary password")).toHaveValue(PASSWORD);
    expect(screen.getByLabelText("Buyer")).toBeChecked();
  });

  it("sends one request for a double click", async () => {
    render(<NewUser />);
    fillNew();
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.url.includes("/functions/v1/"))
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    const create = screen.getByRole("button", { name: "Create" });
    fireEvent.click(create);
    fireEvent.click(create);
    await settle();
    release();
    await settle();
    expect(backend.functionCalls).toHaveLength(1);
  });

  it("keeps the form and says there was no answer", async () => {
    render(<NewUser />);
    fillNew();
    backend.override = () => "hang";
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await advance(10_000);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No answer from the server. Try again.",
    );
    expect(screen.getByLabelText("Temporary password")).toHaveValue(PASSWORD);
  });

  it.each([
    [403, "forbidden", "You are not allowed to do this"],
    [400, "weak_password", "Use at least 8 characters"],
    [500, "server_error", "Something went wrong. Try again."],
  ])("maps %s %s", async (status, code, text) => {
    render(<NewUser />);
    fillNew();
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status, body: { code } }
        : undefined;
    await click("Create");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
  });

  it("shows the session notice on a 401 and keeps the typed text", async () => {
    render(<NewUser />);
    fillNew();
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status: 401, body: { code: "unauthorized" } }
        : undefined;
    await click("Create");
    expect(
      screen.getByText("Your session ended. Sign in again."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("bob@x.com");
  });
});

// ---- one user -------------------------------------------------------------------

async function openUser(id: string) {
  render(<UserDetail id={id} />);
  await settle();
}

describe("a user's page", () => {
  it("says This user could not be found for an unknown id", async () => {
    seedAnna();
    await openUser(newId());
    expect(
      screen.getByText("This user could not be found"),
    ).toBeInTheDocument();
  });

  it("offers Change role, Reset password and Deactivate (Reactivate when inactive)", async () => {
    seedAnna();
    await openUser(ANNA);
    expect(screen.getByText("anna@x.com")).toBeInTheDocument();
    expect(screen.getByText("Cashier - Active")).toBeInTheDocument();
    for (const n of ["Change role", "Reset password", "Deactivate"])
      expect(screen.getByRole("button", { name: n })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
    document.body.innerHTML = "";
    backend.users[0]!.active = false;
    await openUser(ANNA);
    expect(screen.getByRole("button", { name: "Reactivate" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });

  it("offers an Admin no way to change their own role or deactivate themselves", async () => {
    seedSelf();
    await openUser(backend.selfId);
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change role" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
    expect(
      screen.getByText(
        /You cannot change your own role or deactivate yourself/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you will be signed out afterwards/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reset password" }),
    ).toBeVisible();
  });

  it("asks first, naming the email and the change, and Cancel sends nothing", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Deactivate");
    expect(
      screen.getByText(
        "Deactivate anna@x.com? They will not be able to read data or sync.",
      ),
    ).toBeInTheDocument();
    await click("Cancel");
    expect(backend.functionCalls).toHaveLength(1);
    expect(backend.users[0]!.active).toBe(true);
  });

  it("deactivates, then reactivates, with the texts of #44", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Deactivate");
    await click("Confirm");
    expect(live()).toHaveTextContent("Deactivated");
    expect(backend.functionCalls.at(-1)!.body).toEqual({
      action: "set_active",
      id: ANNA,
      active: false,
    });
    expect(screen.getByText("Cashier - Inactive")).toBeInTheDocument();
    await click("Reactivate");
    expect(
      screen.getByText(
        "Reactivate anna@x.com? They will be able to read data and sync again.",
      ),
    ).toBeInTheDocument();
    await click("Confirm");
    expect(live()).toHaveTextContent("Reactivated");
    expect(screen.getByText("Cashier - Active")).toBeInTheDocument();
  });

  it("changes the role", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Change role");
    expect(screen.queryByRole("button", { name: "Make Cashier" })).toBeNull();
    await click("Make Buyer");
    expect(
      screen.getByText(
        "Change anna@x.com to Buyer? Their access changes at once.",
      ),
    ).toBeInTheDocument();
    await click("Confirm");
    expect(live()).toHaveTextContent("Role changed to Buyer");
    expect(screen.getByText("Buyer - Active")).toBeInTheDocument();
    expect(backend.users[0]!.role).toBe("buyer");
  });

  it("resets the password after a check, and clears the field", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Reset password");
    type("New temporary password", "short");
    await click("Continue");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Use at least 8 characters",
    );
    type("New temporary password", PASSWORD);
    await click("Continue");
    expect(
      screen.getByText(
        "Reset the password of anna@x.com? The old password stops working.",
      ),
    ).toBeInTheDocument();
    await click("Confirm");
    expect(live()).toHaveTextContent("Password reset");
    expect(backend.functionCalls.at(-1)!.body).toEqual({
      action: "reset_password",
      id: ANNA,
      password: PASSWORD,
    });
    await click("Reset password");
    expect(screen.getByLabelText("New temporary password")).toHaveValue("");
  });

  it("sends one request for a double click on Confirm", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Deactivate");
    let release: () => void = () => undefined;
    backend.override = async (call) => {
      if (call.url.includes("/functions/v1/"))
        await new Promise<void>((r) => (release = r));
      return undefined;
    };
    const confirm = screen.getByRole("button", { name: "Confirm" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await settle();
    release();
    await settle();
    expect(
      backend.functionCalls.filter((c) => c.body.action === "set_active"),
    ).toHaveLength(1);
  });

  it.each([
    [409, "last_admin", "The last active Admin cannot be changed"],
    [
      409,
      "cannot_modify_self",
      "You cannot change your own role or deactivate yourself",
    ],
    [404, "not_found", "This user no longer exists"],
    [400, "weak_password", "Use at least 8 characters"],
    [403, "forbidden", "You are not allowed to do this"],
    [500, "server_error", "Something went wrong. Try again."],
  ])("maps %s %s", async (status, code, text) => {
    seedAnna();
    await openUser(ANNA);
    await click("Deactivate");
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status, body: { code } }
        : undefined;
    await click("Confirm");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByRole("group", { name: "Confirm" })).toBeNull();
  });

  it("keeps the confirmation and the typed password when there is no answer", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Reset password");
    type("New temporary password", PASSWORD);
    await click("Continue");
    backend.override = () => "hang";
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await advance(10_000);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No answer from the server. Try again.",
    );
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    backend.override = null;
    await click("Cancel");
    expect(screen.getByLabelText("New temporary password")).toHaveValue(
      PASSWORD,
    );
  });

  it("clears the password after a failed reset", async () => {
    seedAnna();
    await openUser(ANNA);
    await click("Reset password");
    type("New temporary password", PASSWORD);
    await click("Continue");
    backend.override = (call) =>
      call.url.includes("/functions/v1/")
        ? { status: 400, body: { code: "weak_password" } }
        : undefined;
    await click("Confirm");
    await click("Reset password");
    expect(screen.getByLabelText("New temporary password")).toHaveValue("");
  });

  it("says Could not load the user with Try again", async () => {
    seedAnna();
    let fail = true;
    backend.override = (call) =>
      fail && call.url.includes("/functions/v1/")
        ? { status: 500, body: {} }
        : undefined;
    await openUser(ANNA);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the user",
    );
    fail = false;
    await click("Try again");
    expect(screen.getByText("anna@x.com")).toBeInTheDocument();
  });
});

// ---- passwords and the endpoint ------------------------------------------------

describe("passwords and the users endpoint", () => {
  it("never reach a URL, the markup, storage, the console or a response body", async () => {
    seedAnna();
    const answers: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      const res = await inner(input as string, init);
      // Only the answers the browser gets (the route handlers' own calls are not Responses)
      if (String(input).startsWith("/api/admin/"))
        answers.push(await res.clone().text());
      return res;
    });
    const out = await captureConsole(async () => {
      const { unmount } = render(<NewUser />);
      fillNew();
      await click("Create");
      unmount();
      render(<UserDetail id={ANNA} />);
      await settle();
      await click("Reset password");
      type("New temporary password", PASSWORD);
      await click("Continue");
      await click("Confirm");
    });
    expect(out).toBe("");
    expect(window.location.href).not.toContain(PASSWORD);
    expect(backend.apiCalls.join("\n")).not.toContain(PASSWORD);
    expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
    expect(JSON.stringify({ ...localStorage })).not.toContain(PASSWORD);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(PASSWORD);
    expect(answers.join("\n")).not.toContain(PASSWORD);
    expect(backend.fake.callsTo("function")).toHaveLength(3);
  });

  it("passes only the five actions to the function, and strips actor fields", async () => {
    seedAnna();
    const post = (body: unknown) =>
      fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const res = await post({
      action: "set_role",
      id: ANNA,
      role: "buyer",
      actor: "evil",
      actor_id: "evil",
    });
    expect(res.status).toBe(200);
    expect(backend.functionCalls.at(-1)!.body).toEqual({
      action: "set_role",
      id: ANNA,
      role: "buyer",
    });
    const before = backend.functionCalls.length;
    for (const body of [
      { action: "delete", id: ANNA },
      { action: "impersonate", id: ANNA },
      { id: ANNA },
      { action: "set_role", id: "nope", role: "buyer" },
      { action: "set_role", id: ANNA, role: "owner" },
      { action: "set_active", id: ANNA, active: "yes" },
      { action: "create", email: "a@x.com", password: 1, role: "buyer" },
    ]) {
      const r = await post(body);
      expect(r.status).toBe(502);
    }
    expect(
      (await fetch("/api/admin/users", { method: "POST", body: "x" })).status,
    ).toBe(502);
    expect(backend.functionCalls).toHaveLength(before);
  });

  it("calls the function with the user's own token and the anon key, nothing else", async () => {
    seedAnna();
    await fetch("/api/admin/users");
    const call = backend.fake.callsTo("function").at(-1)!;
    expect(call.headers.Authorization).toBe(`Bearer ${ADMIN_TOKEN}`);
    expect(call.headers.apikey).toBe(TEST_ANON);
    expect(call.url).toBe("http://supabase.test/functions/v1/admin-users");
  });
});
