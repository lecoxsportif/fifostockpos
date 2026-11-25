import {
  act,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { router } from "expo-router";
import { makeFakeAdminApi } from "../admin/testing/fake-api";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
} from "../auth/testing/harness";
import {
  setAdminApiForTests,
  setAuthServiceForTests,
  setPushDeviceForTests,
  setPushRegistrarForTests,
} from "../runtime";
import { ALERTS_ROUTE } from "./constants";
import type { PushDevice } from "./device";
import type { PushRegistrar } from "./registrar";
import { resetPendingTapForTests } from "./tap";

// The real app/ routes over fakes: a fake phone (device) and a fake registrar. Proves who is
// asked for the permission and where a tap goes. Delivery itself needs a real device.

const LOW_STOCK_TAP = { route: ALERTS_ROUTE };

function setup() {
  let tap: ((data: Record<string, unknown>) => void) | null = null;
  const launch: { data: Record<string, unknown> | null } = { data: null };
  const device: PushDevice = {
    prepare: jest.fn(async () => undefined),
    getPermission: jest.fn(async () => "granted" as const),
    requestPermission: jest.fn(async () => "granted" as const),
    getToken: jest.fn(async () => "ExponentPushToken[x]"),
    onTap: jest.fn((h) => {
      tap = h;
      return () => {
        tap = null;
      };
    }),
    takeLaunchTap: jest.fn(async () => {
      const d = launch.data;
      launch.data = null;
      return d;
    }),
  };
  const registrar: PushRegistrar = {
    register: jest.fn(async () => "registered" as const),
    unregister: jest.fn(async () => undefined),
  };
  setPushDeviceForTests(device);
  setPushRegistrarForTests(registrar);
  return {
    device,
    registrar,
    launch,
    tapNow: (data: Record<string, unknown> = LOW_STOCK_TAP) =>
      act(async () => tap?.(data)),
  };
}

async function mount(account: Account | null, url = "/") {
  const env = makeEnv();
  if (account) seedStore(env.store, account);
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", { initialUrl: url });
  return { env, view };
}

beforeEach(() => {
  resetPendingTapForTests();
  setAdminApiForTests(makeFakeAdminApi());
});
afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
  setPushDeviceForTests(null);
  setPushRegistrarForTests(null);
});

describe("who registers for the push", () => {
  it("a signed-in Admin registers the device", async () => {
    const { registrar } = setup();
    await mount(ACCOUNTS.admin);
    await screen.findByText("Sign out");
    expect(screen).toHavePathname("/admin");
    expect(registrar.register).toHaveBeenCalled();
  });

  it.each([
    ["Cashier", ACCOUNTS.cashier],
    ["Buyer", ACCOUNTS.buyer],
  ])("a %s is never asked and never registers", async (_n, account) => {
    const { registrar, device } = setup();
    await mount(account);
    await screen.findByText("Sign out");
    // Even when they open an Admin URL, the guard sends them home first.
    await act(async () => {
      router.navigate("/admin");
    });
    expect(registrar.register).not.toHaveBeenCalled();
    expect(device.requestPermission).not.toHaveBeenCalled();
    expect(device.getToken).not.toHaveBeenCalled();
  });

  it("a signed-out start registers nothing", async () => {
    const { registrar } = setup();
    await mount(null);
    await screen.findByLabelText("Email");
    expect(registrar.register).not.toHaveBeenCalled();
  });
});

describe("tapping the push", () => {
  it("an Admin in the app goes to the low-stock list", async () => {
    const { tapNow } = setup();
    await mount(ACCOUNTS.admin);
    await screen.findByText("Sign out");
    await tapNow();
    expect(screen).toHavePathname(ALERTS_ROUTE);
  });

  it("the tap that launched the app, for a signed-in Admin, goes to the list", async () => {
    const { launch } = setup();
    launch.data = LOW_STOCK_TAP;
    await mount(ACCOUNTS.admin);
    await waitFor(() => expect(screen).toHavePathname(ALERTS_ROUTE));
  });

  it("signed out: sign-in first, then the list", async () => {
    const { tapNow } = setup();
    const { env } = await mount(null);
    await screen.findByLabelText("Email");
    await tapNow();
    expect(screen).toHavePathname("/sign-in");
    await act(async () => {
      await env.service.signIn(ACCOUNTS.admin.email, ACCOUNTS.admin.password);
    });
    expect(screen).toHavePathname(ALERTS_ROUTE);
  });

  it("signed out, then a Cashier signs in: the tap is dropped and they land at their home", async () => {
    const { tapNow } = setup();
    const { env } = await mount(null);
    await screen.findByLabelText("Email");
    await tapNow();
    await act(async () => {
      await env.service.signIn(
        ACCOUNTS.cashier.email,
        ACCOUNTS.cashier.password,
      );
    });
    expect(screen).toHavePathname("/pos");
  });

  it("a Cashier who taps stays where they are", async () => {
    const { tapNow } = setup();
    await mount(ACCOUNTS.cashier);
    await screen.findByText("Sign out");
    await tapNow();
    expect(screen).toHavePathname("/pos");
  });

  it("a push naming any other route goes nowhere", async () => {
    const { tapNow } = setup();
    await mount(ACCOUNTS.admin);
    await screen.findByText("Sign out");
    await tapNow({ route: "/admin/users" });
    expect(screen).toHavePathname("/admin");
  });
});
