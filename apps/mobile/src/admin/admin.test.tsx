import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { render } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";
import { AppState } from "react-native";
import { AuthError } from "../auth";
import { setAdminApiForTests, setAuthServiceForTests } from "../runtime";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "../auth/testing/harness";
import { AdminApiError } from "./api";
import { AdminPlaceholder, OFFLINE_MESSAGE } from "./AdminScreen";
import { AdminProvider, useAdminConnection } from "./connection";
import { ADMIN_CHECK_INTERVAL_MS, ADMIN_RETRY_MS } from "./constants";
import { ADMIN_ENTRIES } from "./entries";
import { makeFakeAdminApi, type FakeAdminApi } from "./testing/fake-api";

const PAIR = ["purchase_submissions?status=eq.pending", "flags?status=eq.open"];
const offline = () => new AdminApiError("offline");
const timeout = () => new AdminApiError("timeout");

// ---- harness ---------------------------------------------------------------

const handlers: Array<(state: string) => void> = [];
let api: FakeAdminApi;

beforeEach(() => {
  jest.useFakeTimers();
  api = makeFakeAdminApi();
  setAdminApiForTests(api);
  jest.spyOn(AppState, "addEventListener").mockImplementation((_t, h) => {
    const handler = h as (state: string) => void;
    handlers.push(handler);
    return {
      remove: () => {
        const i = handlers.indexOf(handler);
        if (i >= 0) handlers.splice(i, 1);
      },
    };
  });
});

afterEach(() => {
  handlers.splice(0);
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
const foreground = () =>
  act(async () => {
    handlers.slice().forEach((h) => h("active"));
  });

async function mount(
  user: Account | null,
  url = "/admin",
  setup?: (env: Env) => void,
) {
  const env = makeEnv();
  if (user) {
    seedStore(env.store, user);
    // The background profile refresh must agree with the cached profile of the user.
    env.client.profileOverride = user.profile;
  }
  setup?.(env);
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", { initialUrl: url });
  await settle();
  return { env, view };
}

const mountAdmin = (url = "/admin") => mount(ACCOUNTS.admin, url);
const link = (name: string) => screen.getByRole("link", { name });
const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const buttons = () =>
  screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
const rowTexts = (name: string) =>
  within(link(name))
    .getAllByText(/./)
    .map((t) => t.props.children as string);

// ---- B. home and navigation -----------------------------------------------

describe("B. Admin home and navigation", () => {
  it("B1: lists the eight entries in order, with the #24 texts", async () => {
    await mountAdmin();
    expect(screen).toHavePathname("/admin");
    expect(screen.getByRole("header", { name: "Admin home" })).toBeTruthy();
    expect(
      screen.getByText(`Signed in as ${ACCOUNTS.admin.email}`),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("link").map((l) => l.props.accessibilityLabel),
    ).toEqual([
      "Approvals",
      "Items",
      "Stock",
      "Flags",
      "Shifts",
      "Reports",
      "Users",
      "Audit",
    ]);
  });

  it.each(ADMIN_ENTRIES.map((e) => [e.name, e.href]))(
    "B2: %s opens %s with its title, and Back returns to /admin",
    async (name, href) => {
      await mountAdmin();
      await fireEvent.press(link(name));
      await settle();
      expect(screen).toHavePathname(href);
      expect(screen.getByRole("header", { name })).toBeTruthy();
      expect(screen.queryByText("Admin home")).toBeNull();
      await press("Back");
      await settle();
      expect(screen).toHavePathname("/admin");
      expect(screen.getByRole("header", { name: "Admin home" })).toBeTruthy();
    },
  );

  it("B3: the placeholder holds only the title and Back", async () => {
    await render(<AdminPlaceholder title="Section" />);
    expect(screen.getAllByText(/./).map((t) => t.props.children)).toEqual([
      "Section",
      "Back",
    ]);
    expect(
      screen.getAllByRole("button").map((b) => b.props.accessibilityLabel),
    ).toEqual(["Back"]);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByRole("header", { name: "Section" })).toBeTruthy();
  });

  it("B4: a cold-start deep link shows Flags and Back ends on /admin", async () => {
    // Three slashes: the Jest harness reads the host of `fifostockpos://admin/flags` as the
    // host and drops the path, so the path form is the one it can resolve (device: #164).
    await mountAdmin("fifostockpos:///admin/flags");
    expect(screen).toHavePathname("/admin/flags");
    expect(screen.getByRole("header", { name: "Flags" })).toBeTruthy();
    await press("Back");
    await settle();
    expect(screen).toHavePathname("/admin");
    expect(screen.getByRole("header", { name: "Admin home" })).toBeTruthy();
  });

  it("B5: rows are links of at least 48 dp; the only button is Sign out", async () => {
    await mountAdmin();
    for (const l of screen.getAllByRole("link")) {
      expect(l.props.accessibilityRole).toBe("link");
      expect(
        StyleSheet.flatten(l.props.style).minHeight,
      ).toBeGreaterThanOrEqual(48);
    }
    expect(buttons()).toEqual(["Change password", "Sign out"]);
  });

  it("B6: no sync header and no other home's texts", async () => {
    await mountAdmin();
    for (const url of ["/admin", "/admin/flags"]) {
      if (url !== "/admin") await fireEvent.press(link("Flags"));
      await settle();
      expect(screen.queryByText("Online")).toBeNull();
      expect(screen.queryByText("Offline")).toBeNull();
    }
    await press("Back");
    await settle();
    for (const t of ["POS home", "Intake home", "No access"])
      expect(screen.queryByText(t)).toBeNull();
  });
});

// ---- C. role guard ---------------------------------------------------------

describe("C. role guard", () => {
  const routes = ["/admin", ...ADMIN_ENTRIES.map((e) => e.href)];
  const noProfile: Account = { ...ACCOUNTS.admin, profile: null };
  const noRole: Account = {
    ...ACCOUNTS.admin,
    profile: { role: null, active: true },
  };
  const inactiveAdmin: Account = {
    ...ACCOUNTS.admin,
    profile: { role: "admin", active: false },
  };
  const wrong: Array<[string, Account | null, string]> = [
    ["signed out", null, "/sign-in"],
    ["cashier", ACCOUNTS.cashier, "/pos"],
    ["buyer", ACCOUNTS.buyer, "/intake"],
    ["inactive", ACCOUNTS.inactive, "/no-access"],
    ["inactive admin", inactiveAdmin, "/no-access"],
    ["no profile", noProfile, "/no-access"],
    ["no role", noRole, "/no-access"],
  ];
  const cells = wrong.flatMap(([n, a, home]) =>
    [...routes, "/admin/nope"].map((r) => [n, a, home, r] as const),
  );

  it.each(cells)(
    "C1: %s opening %s ends on %s and sends no admin request",
    async (_n, user, home, route) => {
      await mount(user, route);
      await advance(ADMIN_CHECK_INTERVAL_MS * 2);
      expect(screen).toHavePathname(home);
      expect(api.count).not.toHaveBeenCalled();
    },
  );

  it.each([...routes, "/admin/nope"])(
    "C1: an active Admin opening %s",
    async (route) => {
      await mountAdmin(route);
      if (route === "/admin/nope") {
        expect(screen).toHavePathname("/admin");
        expect(screen.getByRole("header", { name: "Admin home" })).toBeTruthy();
      } else {
        expect(screen).toHavePathname(route);
        const title =
          route === "/admin"
            ? "Admin home"
            : ADMIN_ENTRIES.find((e) => e.href === route)!.name;
        expect(screen.getByRole("header", { name: title })).toBeTruthy();
      }
    },
  );

  const itemRoutes = [
    "/admin/items",
    "/admin/items/new",
    "/admin/items/5eed1000-0000-4000-8000-000000000001",
  ];
  const itemCells = wrong.flatMap(([n, a, home]) =>
    itemRoutes.map((r) => [n, a, home, r] as const),
  );

  it.each(itemCells)(
    "C1 (#38): %s opening %s ends on %s and the fake API sees no request",
    async (_n, user, home, route) => {
      await mount(user, route);
      await advance(ADMIN_CHECK_INTERVAL_MS * 2);
      expect(screen).toHavePathname(home);
      expect(api.count).not.toHaveBeenCalled();
      expect(api.request).not.toHaveBeenCalled();
    },
  );

  it("C1: a role the app does not know is No access", async () => {
    await mount(ACCOUNTS.admin, "/admin/flags", (env) => {
      env.client.profileOverride = { role: "superuser", active: true };
    });
    await advance(1000);
    expect(screen).toHavePathname("/no-access");
  });

  it.each(["fifostockpos://admin/audit", "fifostockpos:///admin/audit"])(
    "C2: %s as Cashier lands on /pos",
    async (url) => {
      await mount(ACCOUNTS.cashier, url);
      expect(screen).toHavePathname("/pos");
      expect(api.count).not.toHaveBeenCalled();
    },
  );

  it.each(["fifostockpos://admin/audit", "fifostockpos:///admin/audit"])(
    "C2: %s signed out lands on /sign-in",
    async (url) => {
      await mount(null, url);
      expect(screen).toHavePathname("/sign-in");
      expect(api.count).not.toHaveBeenCalled();
    },
  );

  it("C2: an Admin sees Audit through the deep link", async () => {
    await mountAdmin("fifostockpos:///admin/audit");
    expect(screen).toHavePathname("/admin/audit");
    expect(screen.getByRole("header", { name: "Audit" })).toBeTruthy();
  });

  it.each([
    ["cashier", { role: "cashier", active: true }, "/pos"],
    ["buyer", { role: "buyer", active: true }, "/intake"],
    ["inactive", { role: "admin", active: false }, "/no-access"],
  ])(
    "C4: an Admin refreshed to %s on /admin/flags ends on %s and no more requests run",
    async (_n, profile, home) => {
      const { env } = await mountAdmin("/admin/flags");
      expect(api.calls).toEqual(PAIR);
      env.client.profileOverride = profile;
      await foreground();
      await advance(1000);
      expect(screen).toHavePathname(home);
      const before = api.count.mock.calls.length;
      await advance(ADMIN_CHECK_INTERVAL_MS * 3);
      expect(api.count.mock.calls.length).toBe(before);
    },
  );

  it("C5: sign-out from the Admin home ends on /sign-in with no more requests", async () => {
    const { env } = await mountAdmin();
    const before = api.count.mock.calls.length;
    await press("Sign out");
    await settle();
    expect(screen).toHavePathname("/sign-in");
    await advance(ADMIN_CHECK_INTERVAL_MS * 3);
    expect(api.count.mock.calls.length).toBe(before);
    expect(env.layer.connect).not.toHaveBeenCalled();
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
  });
});

// ---- E. badges -------------------------------------------------------------

describe("E. badges", () => {
  it("E2: counts 3 and 5 label and show only the two rows", async () => {
    api.pending = 3;
    api.flags = 5;
    await mountAdmin();
    expect(rowTexts("Approvals, 3 pending submissions")).toEqual([
      "Approvals",
      "3",
    ]);
    expect(rowTexts("Flags, 5 open flags")).toEqual(["Flags", "5"]);
    for (const n of ["Items", "Stock", "Shifts", "Reports", "Users", "Audit"])
      expect(rowTexts(n)).toEqual([n]);
  });

  it("E3: counts of 1 use the singular", async () => {
    api.pending = 1;
    api.flags = 1;
    await mountAdmin();
    expect(link("Approvals, 1 pending submission")).toBeTruthy();
    expect(link("Flags, 1 open flag")).toBeTruthy();
  });

  it("E4: counts of 0 show nothing", async () => {
    await mountAdmin();
    expect(rowTexts("Approvals")).toEqual(["Approvals"]);
    expect(rowTexts("Flags")).toEqual(["Flags"]);
  });

  it("E5: 99 shows 99, 100 shows 99+ with the long label", async () => {
    api.pending = 99;
    api.flags = 100;
    await mountAdmin();
    expect(rowTexts("Approvals, 99 pending submissions")).toEqual([
      "Approvals",
      "99",
    ]);
    expect(rowTexts("Flags, more than 99 open flags")).toEqual([
      "Flags",
      "99+",
    ]);
    api.pending = 100;
    await advance(ADMIN_CHECK_INTERVAL_MS);
    expect(rowTexts("Approvals, more than 99 pending submissions")).toEqual([
      "Approvals",
      "99+",
    ]);
  });

  it("E6: the two requests are sent together, once per refresh", async () => {
    await mountAdmin();
    expect(api.calls).toEqual(PAIR);
    expect(api.count.mock.calls).toEqual([
      ["purchase_submissions", "status=eq.pending"],
      ["flags", "status=eq.open"],
    ]);
  });

  it("E7: mount, home focus and foreground each send one pair; triggers in flight send nothing", async () => {
    await mountAdmin();
    expect(api.calls).toHaveLength(2);
    await fireEvent.press(link("Flags"));
    await settle();
    expect(api.calls).toHaveLength(2);
    await press("Back");
    await settle();
    expect(api.calls).toHaveLength(4);
    await foreground();
    expect(api.calls).toHaveLength(6);

    let release!: () => void;
    api.hold = new Promise((r) => (release = r));
    await foreground();
    expect(api.calls).toHaveLength(8);
    await foreground();
    await foreground();
    expect(api.calls).toHaveLength(8);
    api.hold = null;
    await act(async () => release());
    await settle();
    await foreground();
    expect(api.calls).toHaveLength(10);
  });

  it("E7: a new pair 30 s after the previous one finished; new counts replace old", async () => {
    api.pending = 3;
    await mountAdmin();
    expect(link("Approvals, 3 pending submissions")).toBeTruthy();
    api.pending = 4;
    await advance(ADMIN_CHECK_INTERVAL_MS - 1);
    expect(api.calls).toHaveLength(2);
    await advance(1);
    expect(api.calls).toHaveLength(4);
    expect(link("Approvals, 4 pending submissions")).toBeTruthy();
  });

  it("E8: 3 then 2 then 0 changes then removes the badge", async () => {
    api.pending = 3;
    await mountAdmin();
    expect(rowTexts("Approvals, 3 pending submissions")).toContain("3");
    api.pending = 2;
    await advance(ADMIN_CHECK_INTERVAL_MS);
    expect(rowTexts("Approvals, 2 pending submissions")).toContain("2");
    api.pending = 0;
    await advance(ADMIN_CHECK_INTERVAL_MS);
    expect(rowTexts("Approvals")).toEqual(["Approvals"]);
  });

  it.each(["server", "bad_response", "unauthorized", "forbidden"] as const)(
    "E9: a %s failure clears that badge only, and a later success brings it back",
    async (kind) => {
      api.pending = 3;
      api.flags = 5;
      await mountAdmin();
      api.pending = new AdminApiError(kind);
      api.flags = 6;
      await advance(ADMIN_CHECK_INTERVAL_MS);
      expect(rowTexts("Approvals")).toEqual(["Approvals"]);
      expect(rowTexts("Flags, 6 open flags")).toEqual(["Flags", "6"]);
      expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
      api.pending = 3;
      await advance(ADMIN_CHECK_INTERVAL_MS);
      expect(rowTexts("Approvals, 3 pending submissions")).toContain("3");
    },
  );

  it("E10: a late answer after sign-out changes nothing and logs no warning", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    let release!: () => void;
    api.hold = new Promise((r) => (release = r));
    api.pending = 4;
    await mountAdmin();
    await press("Sign out");
    await settle();
    expect(screen).toHavePathname("/sign-in");
    await act(async () => release());
    await advance(ADMIN_CHECK_INTERVAL_MS * 2);
    expect(screen).toHavePathname("/sign-in");
    expect(api.calls).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

// ---- F. offline ------------------------------------------------------------

describe("F. offline", () => {
  const bothOffline = () => {
    api.pending = offline();
    api.flags = offline();
  };

  it.each([
    ["offline and offline", offline, offline],
    ["timeout and timeout", timeout, timeout],
    ["offline and timeout", offline, timeout],
  ])(
    "F1: %s shows the message and no children on /admin and each sub-screen",
    async (_n, a, b) => {
      for (const url of ["/admin", ...ADMIN_ENTRIES.map((e) => e.href)]) {
        api.pending = a();
        api.flags = b();
        await mountAdmin(url);
        expect(
          screen.getByText("you need an internet connection"),
        ).toBeTruthy();
        expect(screen.queryAllByRole("link")).toHaveLength(0);
        expect(screen.queryByText(/Signed in as/)).toBeNull();
        expect(screen.queryByText(/pending submission/)).toBeNull();
        await screen.unmount();
      }
    },
  );

  it("F2: one request answered keeps the content, shows the flags badge only", async () => {
    api.pending = offline();
    api.flags = 4;
    await mountAdmin();
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(rowTexts("Flags, 4 open flags")).toEqual(["Flags", "4"]);
    expect(rowTexts("Approvals")).toEqual(["Approvals"]);
  });

  it.each(["server", "unauthorized"] as const)(
    "F3: both requests %s is online with no badges",
    async (kind) => {
      api.pending = new AdminApiError(kind);
      api.flags = new AdminApiError(kind);
      await mountAdmin();
      expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
      expect(rowTexts("Approvals")).toEqual(["Approvals"]);
      expect(rowTexts("Flags")).toEqual(["Flags"]);
    },
  );

  it("F4: the offline view has the heading, message, Try again, Back and Sign out", async () => {
    bothOffline();
    await mountAdmin("/admin/flags");
    expect(screen.getByRole("header", { name: "Flags" })).toBeTruthy();
    expect(screen.getByText(OFFLINE_MESSAGE).props.accessibilityRole).toBe(
      "alert",
    );
    expect(buttons()).toEqual(["Try again", "Back", "Sign out"]);
    await screen.unmount();
    await mountAdmin("/admin");
    expect(screen.getByRole("header", { name: "Admin home" })).toBeTruthy();
    expect(buttons()).toEqual(["Try again", "Sign out"]);
    for (const b of screen.getAllByRole("button"))
      expect(
        StyleSheet.flatten(b.props.style).minHeight,
      ).toBeGreaterThanOrEqual(48);
  });

  it("F5: offline then online without restart: back after the 5 s retry", async () => {
    bothOffline();
    await mountAdmin();
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    api.pending = 2;
    api.flags = 1;
    await advance(ADMIN_RETRY_MS - 1);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(api.calls).toHaveLength(2);
    await advance(1);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(rowTexts("Approvals, 2 pending submissions")).toContain("2");
    expect(rowTexts("Flags, 1 open flag")).toContain("1");
  });

  it("F6: the same screen returns after recovery", async () => {
    bothOffline();
    await mountAdmin("/admin/flags");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen).toHavePathname("/admin/flags");
    api.pending = 0;
    api.flags = 0;
    await advance(ADMIN_RETRY_MS);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(screen).toHavePathname("/admin/flags");
    expect(screen.getByRole("header", { name: "Flags" })).toBeTruthy();
    expect(screen.queryByText("Admin home")).toBeNull();
  });

  it("F7: Try again sends one pair, reads Checking..., ignores a double tap, keeps the message on failure", async () => {
    bothOffline();
    await mountAdmin();
    let release!: () => void;
    api.hold = new Promise((r) => (release = r));
    await press("Try again");
    await settle();
    const busy = screen.getByRole("button", { name: "Checking..." });
    expect(busy).toBeDisabled();
    await fireEvent.press(busy);
    await fireEvent.press(busy);
    expect(api.calls).toHaveLength(4);
    api.hold = null;
    await act(async () => release());
    await settle();
    expect(api.calls).toHaveLength(4);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("F7: online, Try again restores the content at once", async () => {
    bothOffline();
    await mountAdmin();
    api.pending = 7;
    api.flags = 0;
    await press("Try again");
    await settle();
    expect(api.calls).toHaveLength(4);
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
    expect(rowTexts("Approvals, 7 pending submissions")).toContain("7");
  });

  it("F8: foreground while offline sends one pair and restarts the 5 s timer", async () => {
    bothOffline();
    await mountAdmin();
    await advance(3000);
    await foreground();
    expect(api.calls).toHaveLength(4);
    await advance(ADMIN_RETRY_MS - 1);
    expect(api.calls).toHaveLength(4);
    await advance(1);
    expect(api.calls).toHaveLength(6);
  });

  it("F9: reportError(offline) shows the message at once; other errors change nothing", async () => {
    function Probe() {
      const c = useAdminConnection();
      return (
        <>
          <Text>{`status ${c.status}`}</Text>
          <Text onPress={() => c.reportError(new AdminApiError("server"))}>
            report server
          </Text>
          <Text onPress={() => c.reportError(new Error("plain"))}>
            report plain
          </Text>
          <Text onPress={() => c.reportError(timeout())}>report timeout</Text>
          <Text onPress={() => c.reportError(offline())}>report offline</Text>
        </>
      );
    }
    await render(
      <AdminProvider>
        <Probe />
      </AdminProvider>,
    );
    await settle();
    expect(screen.getByText("status online")).toBeTruthy();
    await fireEvent.press(screen.getByText("report server"));
    await fireEvent.press(screen.getByText("report plain"));
    expect(screen.getByText("status online")).toBeTruthy();
    await fireEvent.press(screen.getByText("report offline"));
    expect(screen.getByText("status offline")).toBeTruthy();
    // The retry then restores it from the fake helper, which answers.
    await advance(ADMIN_RETRY_MS);
    expect(screen.getByText("status online")).toBeTruthy();
    await fireEvent.press(screen.getByText("report timeout"));
    expect(screen.getByText("status offline")).toBeTruthy();
  });

  it("F10: cold start offline as a cached Admin: message, and Sign out ends on /sign-in", async () => {
    bothOffline();
    const { env } = await mount(ACCOUNTS.admin, "/", (e) => {
      e.client.failAll = new AuthError("offline");
    });
    expect(screen).toHavePathname("/admin");
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    await press("Sign out");
    await settle();
    expect(screen).toHavePathname("/sign-in");
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
  });

  it("F11: no badge from an earlier online period is shown while offline", async () => {
    api.pending = 3;
    api.flags = 5;
    await mountAdmin();
    expect(link("Approvals, 3 pending submissions")).toBeTruthy();
    bothOffline();
    await advance(ADMIN_CHECK_INTERVAL_MS);
    expect(screen.getByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText(/pending submissions/)).toBeNull();
    expect(screen.queryByLabelText(/open flags/)).toBeNull();
    expect(screen.queryByText("3")).toBeNull();
    expect(screen.queryByText("5")).toBeNull();
  });
});
