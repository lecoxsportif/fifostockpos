import { randomUUID } from "node:crypto";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { router } from "expo-router";
import type { DataLayerPort } from "../auth/types";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "../auth/testing/harness";
import {
  resetCameraMock,
  setPermission,
} from "../components/LiveCamera/testing/camera-mock";
import { makeHarness, seedItems } from "../db/testing/harness";
import { setAdminApiForTests, setAuthServiceForTests } from "../runtime";
import { makeFakeAdminApi } from "../admin/testing/fake-api";
import { controlLayer } from "./testing/mock-layer";

/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock(
  "expo-camera",
  () => require("../components/LiveCamera/testing/camera-mock").expoCameraMock,
);
jest.mock(
  "expo-location",
  () =>
    require("../components/LiveCamera/testing/location-mock").expoLocationMock,
);
jest.mock(
  "expo-file-system",
  () =>
    require("../components/LiveCamera/testing/files-mock").expoFileSystemMock,
);
jest.mock(
  "expo-image-manipulator",
  () =>
    require("../components/LiveCamera/testing/manipulator-mock")
      .expoManipulatorMock,
);
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => {
  resetCameraMock();
  setPermission("granted");
});
beforeEach(() => setAdminApiForTests(makeFakeAdminApi()));
afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
});

async function mount(env: Env, url: string) {
  setAuthServiceForTests(env.service);
  return renderRouter("./app", { initialUrl: url });
}

/** A real data layer over FakeDatabase, handed to the app as the signed-in user's layer. */
async function mountReal(who: Account, url: string) {
  const h = makeHarness({ userId: who.id });
  seedItems(h.db);
  const watchStatus = jest.fn(h.layer.watchStatus);
  const port = { ...h.layer, watchStatus } as unknown as DataLayerPort;
  const env = makeEnv({ dataLayer: port });
  seedStore(env.store, who);
  await mount(env, url);
  return { h, env, watchStatus };
}

const header = () => screen.findByTestId("sync-header");
const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));

describe("A. placement", () => {
  const cashierRoutes = [
    "/pos",
    "/pos/cart",
    "/pos/close-shift",
    "/pos/sales",
    `/pos/sales/${randomUUID()}`,
  ];
  const buyerRoutes = [
    "/intake",
    "/intake/melchior",
    "/intake/makola",
    "/intake/submissions",
  ];

  it.each(cashierRoutes)(
    "A: cashier %s has exactly one header",
    async (url) => {
      await mountReal(ACCOUNTS.cashier, url);
      await header();
      expect(screen.getAllByTestId("sync-header")).toHaveLength(1);
    },
  );

  it.each(buyerRoutes)("A: buyer %s has exactly one header", async (url) => {
    await mountReal(ACCOUNTS.buyer, url);
    await header();
    expect(screen.getAllByTestId("sync-header")).toHaveLength(1);
  });

  it("A: the header is the first element of the group, above the screen", async () => {
    await mountReal(ACCOUNTS.buyer, "/intake");
    const h = await header();
    const siblings = h.parent!.children;
    expect(siblings[0]).toBe(h);
  });

  it("A: moving between screens does not remount it (subscriptions are made once)", async () => {
    const { watchStatus } = await mountReal(ACCOUNTS.cashier, "/pos");
    await header();
    await act(async () => router.navigate("/pos/sales"));
    await act(async () => router.navigate("/pos/cart"));
    await act(async () => router.navigate("/pos"));
    expect(screen.getAllByTestId("sync-header")).toHaveLength(1);
    expect(watchStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["admin", ACCOUNTS.admin, "/admin", "Admin home"],
    ["No access", ACCOUNTS.inactive, "/no-access", undefined],
  ])("A: no header for %s", async (_n, who, url, text) => {
    const env = makeEnv();
    seedStore(env.store, who);
    await mount(env, url);
    if (text) await screen.findByText(text);
    await act(async () => {});
    expect(screen.queryByTestId("sync-header")).toBeNull();
    expect(env.layer.watchStatus).not.toHaveBeenCalled();
  });

  it("A: no header on /sign-in", async () => {
    const env = makeEnv();
    await mount(env, "/sign-in");
    await screen.findByLabelText("Email");
    expect(screen.queryByTestId("sync-header")).toBeNull();
  });

  it("A: no header while the auth state is loading", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.buyer);
    let release!: () => void;
    env.store.gate = new Promise<void>((r) => (release = r));
    await mount(env, "/intake");
    expect(screen.getByText("Loading")).toBeTruthy();
    expect(screen.queryByTestId("sync-header")).toBeNull();
    await act(async () => release());
    await header();
  });

  it("A: after sign-out the header is gone and every unsubscribe was called", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.buyer);
    await mount(env, "/intake");
    await header();
    await press("Sign out");
    await screen.findByLabelText("Email");
    expect(screen.queryByTestId("sync-header")).toBeNull();
    const handed = [
      env.layer.watchStatus,
      env.layer.watchPendingCount,
      env.layer.failedUploads.watch,
      env.layer.watchOldestQueuedAt,
    ].flatMap((m) => m.mock.results.map((r) => r.value as jest.Mock));
    expect(handed.length).toBeGreaterThanOrEqual(4);
    for (const unsub of handed) expect(unsub).toHaveBeenCalled();
  });
});

describe("D. pending count", () => {
  it("D: the count equals the Intake home text on the same screen", async () => {
    const env = makeEnv();
    controlLayer(env, { pending: 4 });
    seedStore(env.store, ACCOUNTS.buyer);
    await mount(env, "/intake");
    const h = await header();
    const both = await screen.findAllByText("4 waiting to upload");
    expect(both).toHaveLength(2);
    expect(within(h).getByText("4 waiting to upload")).toBeTruthy();
  });

  it("D: over the real data layer offline, a shift open, a sale and the upload move the count", async () => {
    const { h } = await mountReal(ACCOUNTS.cashier, "/intake");
    h.db.setStatus({ connected: false, lastSyncedAt: null });
    const bar = await header();
    expect(
      await within(bar).findByText("Nothing waiting to upload"),
    ).toBeTruthy();
    expect(within(bar).getByText("Offline")).toBeTruthy();

    const shiftId = await h.layer.shifts.open({ openingFloat: 0 });
    await within(bar).findByText("1 waiting to upload");

    const milk = h.db.rows("items")[0]!.id as string;
    await h.layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: milk, quantity: 1, chargedUnitPrice: 100 }],
    });
    await within(bar).findByText("3 waiting to upload");

    h.db.setStatus({ connected: true });
    await h.layer.connector.uploadData(h.db);
    await within(bar).findByText("Nothing waiting to upload");
    expect(within(bar).getByText("Online")).toBeTruthy();
  });
});

describe("G. opening the details and coming back", () => {
  it("G: a tap opens it, Back returns to the Intake home with its text, a double tap pushes once", async () => {
    const env = makeEnv();
    controlLayer(env, { pending: 4 });
    seedStore(env.store, ACCOUNTS.buyer);
    await mount(env, "/intake");
    const h = await header();
    await fireEvent.press(h);
    await fireEvent.press(h);
    await screen.findByRole("header", { name: "Sync status" });
    expect(screen).toHavePathname("/sync-status");
    await press("Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    expect(screen.getAllByText("4 waiting to upload")).toHaveLength(2);
  });

  it("G: a tap on /pos opens it", async () => {
    const env = makeEnv();
    seedStore(env.store, ACCOUNTS.cashier);
    await mount(env, "/pos");
    await fireEvent.press(await header());
    await screen.findByRole("header", { name: "Sync status" });
    expect(screen).toHavePathname("/sync-status");
    await press("Back");
    await screen.findByText("POS home");
    expect(screen).toHavePathname("/pos");
  });

  it.each([
    [ACCOUNTS.cashier, "/pos"],
    [ACCOUNTS.buyer, "/intake"],
  ])("G: Back from a cold start goes home (%s)", async (who, home) => {
    const env = makeEnv();
    seedStore(env.store, who);
    await mount(env, "/sync-status");
    await screen.findByRole("header", { name: "Sync status" });
    await press("Back");
    await act(async () => {});
    expect(screen).toHavePathname(home);
    expect(screen.queryByRole("header", { name: "Sync status" })).toBeNull();
  });
});

describe("G. access to /sync-status", () => {
  it.each([
    ["cashier", ACCOUNTS.cashier, "/sync-status"],
    ["buyer", ACCOUNTS.buyer, "/sync-status"],
    ["admin", ACCOUNTS.admin, "/admin"],
    ["No access", ACCOUNTS.inactive, "/no-access"],
    ["signed out", null, "/sign-in"],
  ])("G: %s ends on %s", async (_n, who, path) => {
    const env = makeEnv();
    if (who) seedStore(env.store, who);
    await mount(env, "/sync-status");
    if (path === "/sync-status") {
      await screen.findByRole("header", { name: "Sync status" });
      expect(screen.getByText("Sync now")).toBeTruthy();
    } else {
      await screen.findAllByText(
        path === "/admin"
          ? "Admin home"
          : path === "/no-access"
            ? /access/i
            : "Sign in",
      );
      expect(screen.queryByRole("header", { name: "Sync status" })).toBeNull();
      expect(screen.queryByText("Sync now")).toBeNull();
      expect(screen.queryByText(/Last synced/)).toBeNull();
    }
    expect(screen).toHavePathname(path);
  });

  it("H: a second user on the same phone gets a fresh layer with no failed rows", async () => {
    const env1 = makeEnv();
    controlLayer(env1, {
      failed: [
        {
          id: "f1",
          tableName: "sales",
          recordId: "r",
          op: "PUT",
          payload: "{}",
          errorCode: null,
          errorMessage: null,
          httpStatus: null,
          reason: "rejected",
          failedAt: "2026-11-14T10:00:00.000Z",
        },
      ],
    });
    seedStore(env1.store, ACCOUNTS.cashier);
    await mount(env1, "/sync-status");
    await screen.findByTestId("sync-failed-f1");

    const env2 = makeEnv();
    seedStore(env2.store, ACCOUNTS.cashier2);
    await mount(env2, "/sync-status");
    await screen.findByRole("header", { name: "Sync status" });
    expect(screen.queryByTestId("sync-failed-f1")).toBeNull();
    expect(screen.queryByText("Failed to upload")).toBeNull();
  });
});
