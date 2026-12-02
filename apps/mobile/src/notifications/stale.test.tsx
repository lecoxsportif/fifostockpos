import { act, render } from "@testing-library/react-native";
import { AuthProvider, type AppStateSource } from "../auth/provider";
import { ACCOUNTS, T0, makeEnv, seedStore } from "../auth/testing/harness";
import type { AuthState } from "../auth/types";
import { SYNC_STALE_AFTER_HOURS } from "../sync/constants";
import { controlLayer } from "../sync/testing/mock-layer";
import { StaleUploadNotifier } from "./components";
import type { LocalNotification, PermissionState, PushDevice } from "./device";
import {
  STALE_BODY,
  STALE_TITLE,
  staleDueAt,
  startStaleScheduler,
} from "./stale";
import { handleStaleTap, resetPendingTapForTests } from "./tap";

// #163: the stale-upload reminder, against a fake notifier (the phone's notification system).

const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const LIMIT = SYNC_STALE_AFTER_HOURS * H;
const GRACE = S;
const iso = (ms: number) => new Date(ms).toISOString();

function fakeNotifier(
  permission: PermissionState = "granted",
  afterPrompt: PermissionState = "granted",
) {
  const scheduled = new Map<string, LocalNotification>();
  const calls = { channel: 0, request: 0, schedule: 0, cancel: 0 };
  const order: string[] = [];
  const fail = { schedule: false, cancel: false, permission: false };
  let status = permission;
  const device: PushDevice = {
    prepare: jest.fn(async () => undefined),
    getPermission: jest.fn(async () => {
      if (fail.permission) throw new Error("boom");
      return status;
    }),
    requestPermission: jest.fn(async () => {
      calls.request++;
      order.push("request");
      if (fail.permission) throw new Error("boom");
      status = afterPrompt;
      return status;
    }),
    getToken: jest.fn(async () => "t"),
    onTap: jest.fn(() => () => undefined),
    takeLaunchTap: jest.fn(async () => null),
    prepareStaleChannel: jest.fn(async () => {
      calls.channel++;
      order.push("channel");
    }),
    scheduleLocal: jest.fn(async (n: LocalNotification) => {
      if (fail.schedule) throw new Error("boom");
      calls.schedule++;
      order.push("schedule");
      scheduled.set(n.id, n);
    }),
    cancelLocal: jest.fn(async (id: string) => {
      if (fail.cancel) throw new Error("boom");
      calls.cancel++;
      scheduled.delete(id);
    }),
  };
  return { device, scheduled, calls, order, fail };
}

function fakeAppState() {
  const handlers = new Set<(active: boolean) => void>();
  const source: AppStateSource = {
    subscribe: () => () => undefined,
    subscribeChanges(on) {
      handlers.add(on);
      return () => handlers.delete(on);
    },
  };
  return {
    source,
    set: (active: boolean) =>
      act(async () => handlers.forEach((h) => h(active))),
  };
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

type Init = Parameters<typeof controlLayer>[1];
type Account = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];
const NO_APP_STATE = { subscribe: () => () => undefined };

async function mount(
  init: Init,
  device: PushDevice,
  account: Account = ACCOUNTS.cashier,
  tweak?: (env: ReturnType<typeof makeEnv>) => void,
) {
  const env = makeEnv();
  const controls = controlLayer(env, init);
  tweak?.(env);
  seedStore(env.store, account);
  const appState = fakeAppState();
  await render(
    <AuthProvider service={env.service} appState={NO_APP_STATE}>
      <StaleUploadNotifier device={device} appState={appState.source} />
    </AuthProvider>,
  );
  await settle();
  return { env, controls, appState };
}

const only = (n: ReturnType<typeof fakeNotifier>) => {
  expect(n.scheduled.size).toBe(1);
  return n.scheduled.get("sync-stale")!;
};

let errorSpy: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  resetPendingTapForTests();
});
afterEach(() => {
  expect(errorSpy).not.toHaveBeenCalled();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("A. when it is scheduled", () => {
  it("pending 2, oldest 1 h ago: one notification at oldest + limit + 1 s", async () => {
    const n = fakeNotifier();
    const oldest = T0 - H;
    await mount({ pending: 2, oldest: iso(oldest) }, n.device);
    const s = only(n);
    expect(s.at.getTime()).toBe(oldest + LIMIT + GRACE);
    expect(s.at.getTime()).toBe(T0 + (SYNC_STALE_AFTER_HOURS - 1) * H + GRACE);
  });

  it("pending 0 or oldest null: nothing is scheduled and an old one is cancelled", async () => {
    const n = fakeNotifier();
    const { controls } = await mount(
      { pending: 2, oldest: iso(T0 - H) },
      n.device,
    );
    expect(n.scheduled.size).toBe(1);
    await controls.pending.emit(0);
    await settle();
    expect(n.scheduled.size).toBe(0);

    const m = fakeNotifier();
    await mount({ pending: 2, oldest: null }, m.device);
    expect(m.scheduled.size).toBe(0);
    expect(m.calls.request).toBe(0);
  });

  it("the queue drains while the app is open: cancelled", async () => {
    const n = fakeNotifier();
    const { controls } = await mount(
      { pending: 3, oldest: iso(T0 - H) },
      n.device,
    );
    expect(n.scheduled.size).toBe(1);
    await controls.pending.emit(0);
    await controls.oldest.emit(null);
    await settle();
    expect(n.scheduled.size).toBe(0);
  });

  it("the oldest changes: the due time moves, still exactly one", async () => {
    const n = fakeNotifier();
    const { controls } = await mount(
      { pending: 2, oldest: iso(T0 - 3 * H) },
      n.device,
    );
    expect(only(n).at.getTime()).toBe(T0 - 3 * H + LIMIT + GRACE);
    await controls.pending.emit(1);
    await controls.oldest.emit(iso(T0 - H));
    await settle();
    expect(only(n).at.getTime()).toBe(T0 - H + LIMIT + GRACE);
  });

  it("already stale: 60 s from now, and again 60 s from the moment the app goes to the background", async () => {
    const n = fakeNotifier();
    const { appState } = await mount(
      { pending: 2, oldest: iso(T0 - 20 * H) },
      n.device,
    );
    expect(only(n).at.getTime()).toBe(T0 + MIN);
    jest.setSystemTime(T0 + 5 * MIN);
    await appState.set(false);
    await settle();
    expect(only(n).at.getTime()).toBe(T0 + 5 * MIN + MIN);
  });

  it("carries the route the real device's handler keys on to stay quiet in the foreground", async () => {
    // The suppression itself lives in expo.ts (it needs the native module, see #248); Jest can
    // prove the payload that handler reads.
    const n = fakeNotifier();
    await mount({ pending: 1, oldest: iso(T0 - 20 * H) }, n.device);
    expect(only(n).data).toEqual({ route: "/sync-status" });
  });

  it("oldest in the future (clock moved back): never earlier than 60 s from now", async () => {
    const n = fakeNotifier();
    const oldest = T0 + 30 * H;
    await mount({ pending: 1, oldest: iso(oldest) }, n.device);
    expect(only(n).at.getTime()).toBe(oldest + LIMIT + GRACE);
    expect(staleDueAt(T0 - 100 * H, T0)).toBe(T0 + MIN);
  });

  it("the clock changes while the app is closed: the foreground recomputes", async () => {
    const n = fakeNotifier();
    const { appState } = await mount(
      { pending: 1, oldest: iso(T0 - H) },
      n.device,
    );
    jest.setSystemTime(T0 + 20 * H); // stale on the new clock
    await appState.set(true);
    await settle();
    expect(only(n).at.getTime()).toBe(T0 + 20 * H + MIN);
  });

  it("a burst of changes in one tick leaves one notification, the last state wins", async () => {
    const n = fakeNotifier();
    const { controls } = await mount(
      { pending: 1, oldest: iso(T0 - H) },
      n.device,
    );
    n.calls.schedule = 0;
    await act(async () => {
      controls.pending.emitRaw(1);
      controls.pending.emitRaw(2);
      controls.oldest.emitRaw(iso(T0 - 2 * H));
      controls.pending.emitRaw(3);
    });
    await settle();
    expect(n.calls.schedule).toBe(1);
    expect(only(n).at.getTime()).toBe(T0 - 2 * H + LIMIT + GRACE);
  });
});

describe("B. what it says", () => {
  it("exact title and body, no digit but the limit, no record or submission", async () => {
    const n = fakeNotifier();
    await mount({ pending: 2, oldest: iso(T0 - H) }, n.device);
    const s = only(n);
    expect(s.title).toBe("Waiting too long to upload");
    expect(s.body).toBe(
      "Something saved on this phone has waited more than 12 hours to upload. Open the app and connect to the internet.",
    );
    expect(STALE_TITLE).toBe(s.title);
    expect(STALE_BODY).toBe(s.body);
    for (const text of [s.title, s.body]) {
      expect(text.replace(String(SYNC_STALE_AFTER_HOURS), "")).not.toMatch(
        /\d|record|submission/i,
      );
    }
    expect(Object.keys(s.data)).toEqual(["route"]);
    expect(s.data).toEqual({ route: "/sync-status" });
  });

  it("the channel is created before the first schedule and only once", async () => {
    const n = fakeNotifier();
    const { controls } = await mount(
      { pending: 1, oldest: iso(T0 - H) },
      n.device,
    );
    await controls.oldest.emit(iso(T0 - 2 * H));
    await settle();
    expect(n.calls.channel).toBe(1);
    expect(n.order.indexOf("channel")).toBeLessThan(
      n.order.indexOf("schedule"),
    );
    expect(n.calls.schedule).toBeGreaterThanOrEqual(2);
  });
});

describe("B. the tap", () => {
  const signedIn = (
    access: "cashier" | "buyer" | "admin" | "none",
  ): AuthState => ({
    status: "signedIn",
    userId: "u",
    email: "e",
    role: access === "none" ? null : access,
    active: true,
    access,
  });
  const tap = { route: "/sync-status" };
  const signedOut: AuthState = { status: "signedOut", notice: null };

  it.each(["cashier", "buyer"] as const)(
    "%s: pushes /sync-status once",
    (a) => {
      const push = jest.fn();
      handleStaleTap(tap, signedIn(a), push);
      expect(push).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith("/sync-status");
    },
  );

  it.each([
    ["admin", signedIn("admin")],
    ["no access", signedIn("none")],
    ["signed out", signedOut],
    ["loading", { status: "loading" } as AuthState],
  ])("%s: nothing is pushed", (_n, state) => {
    const push = jest.fn();
    handleStaleTap(tap, state, push);
    expect(push).not.toHaveBeenCalled();
  });

  it("a signed-out tap is not remembered for the next sign-in", () => {
    const push = jest.fn();
    handleStaleTap(tap, signedOut, push);
    handleStaleTap({}, signedIn("cashier"), push);
    expect(push).not.toHaveBeenCalled();
  });

  it("any other route is ignored, including the low-stock list", () => {
    const push = jest.fn();
    for (const route of ["/admin/stock/alerts", "/pos", "", undefined])
      handleStaleTap({ route }, signedIn("cashier"), push);
    expect(push).not.toHaveBeenCalled();
  });
});

describe("C. permission", () => {
  it("not asked while the queue is empty; asked once when it fills, even after 1, 0, 1", async () => {
    const n = fakeNotifier("undetermined");
    const { controls } = await mount({ pending: 0, oldest: null }, n.device);
    expect(n.calls.request).toBe(0);
    await controls.oldest.emit(iso(T0 - H));
    await controls.pending.emit(1);
    await settle();
    expect(n.calls.request).toBe(1);
    expect(n.scheduled.size).toBe(1);
    await controls.pending.emit(0);
    await settle();
    await controls.pending.emit(1);
    await settle();
    expect(n.calls.request).toBe(1);
  });

  it("denied at the prompt: nothing scheduled, nothing thrown", async () => {
    const n = fakeNotifier("undetermined", "denied");
    await mount({ pending: 2, oldest: iso(T0 - H) }, n.device);
    expect(n.calls.request).toBe(1);
    expect(n.scheduled.size).toBe(0);
    expect(n.calls.channel).toBe(0);
  });

  it("already granted: no prompt, scheduled. Already denied: no prompt, nothing scheduled", async () => {
    const granted = fakeNotifier("granted");
    await mount({ pending: 2, oldest: iso(T0 - H) }, granted.device);
    expect(granted.calls.request).toBe(0);
    expect(granted.scheduled.size).toBe(1);

    const denied = fakeNotifier("denied");
    await mount({ pending: 2, oldest: iso(T0 - H) }, denied.device);
    expect(denied.calls.request).toBe(0);
    expect(denied.scheduled.size).toBe(0);
  });

  it("Admin: no prompt, nothing scheduled, no watch", async () => {
    const n = fakeNotifier("undetermined");
    const { env } = await mount(
      { pending: 2, oldest: iso(T0 - H) },
      n.device,
      ACCOUNTS.admin,
    );
    expect(n.calls.request).toBe(0);
    expect(n.scheduled.size).toBe(0);
    expect(env.layer.watchPendingCount).not.toHaveBeenCalled();
  });

  it("makes no network call", async () => {
    const fetchSpy = jest.fn();
    const original = global.fetch;
    global.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const n = fakeNotifier();
      await mount({ pending: 2, oldest: iso(T0 - H) }, n.device);
      expect(n.scheduled.size).toBe(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      global.fetch = original;
    }
  });
});

describe("D. sign-out, roles and failures", () => {
  it("sign-out cancels, unsubscribes everything and leaves no timer; the next Buyer with an empty queue gets nothing", async () => {
    const n = fakeNotifier();
    const { env, controls } = await mount(
      { pending: 2, oldest: iso(T0 - H) },
      n.device,
    );
    expect(n.scheduled.size).toBe(1);
    await act(async () => {
      await env.service.signOut();
    });
    await settle();
    expect(n.scheduled.size).toBe(0);
    expect(controls.pending.allUnsubscribed()).toBe(true);
    expect(controls.oldest.allUnsubscribed()).toBe(true);

    controlLayer(env, { pending: 0, oldest: null }); // the Buyer's queue is empty
    await act(async () => {
      await env.service.signIn(ACCOUNTS.buyer.email, ACCOUNTS.buyer.password);
    });
    await settle();
    expect(n.scheduled.size).toBe(0);
  });

  it("the scheduler starts no timer: after stop none is left", async () => {
    const n = fakeNotifier();
    const env = makeEnv();
    const controls = controlLayer(env, { pending: 2, oldest: iso(T0 - H) });
    const before = jest.getTimerCount();
    const scheduler = startStaleScheduler({
      device: n.device,
      layer: env.layer as never,
      appState: fakeAppState().source,
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(n.scheduled.size).toBe(1);
    scheduler.stop();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(n.scheduled.size).toBe(0);
    expect(controls.pending.allUnsubscribed()).toBe(true);
    expect(jest.getTimerCount()).toBe(before);
  });

  it("the next person signing in as Admin gets nothing", async () => {
    const n = fakeNotifier();
    const { env } = await mount({ pending: 2, oldest: iso(T0 - H) }, n.device);
    expect(n.scheduled.size).toBe(1);
    await act(async () => {
      await env.service.signOut();
    });
    await act(async () => {
      await env.service.signIn(ACCOUNTS.admin.email, ACCOUNTS.admin.password);
    });
    await settle();
    expect(n.scheduled.size).toBe(0);
  });

  it.each(["schedule", "cancel", "permission"] as const)(
    "a notifier that throws on %s throws nothing out",
    async (what) => {
      const n = fakeNotifier("undetermined");
      n.fail[what] = true;
      const { controls } = await mount(
        { pending: 2, oldest: iso(T0 - H) },
        n.device,
      );
      await controls.pending.emit(0);
      await controls.pending.emit(2);
      await settle();
      // A failing cancel leaves the old one; the last schedule still went through.
      expect(n.scheduled.size).toBe(what === "cancel" ? 1 : 0);
    },
  );

  it("a device without local notifications (no native module) asks nothing and schedules nothing", async () => {
    const n = fakeNotifier();
    const bare: PushDevice = {
      prepare: n.device.prepare,
      getPermission: n.device.getPermission,
      requestPermission: n.device.requestPermission,
      getToken: n.device.getToken,
      onTap: n.device.onTap,
      takeLaunchTap: n.device.takeLaunchTap,
    };
    await mount({ pending: 2, oldest: iso(T0 - H) }, bare);
    expect(n.calls.request).toBe(0);
    expect(n.scheduled.size).toBe(0);
  });

  it.each(["watchPendingCount", "watchOldestQueuedAt"] as const)(
    "the data layer throws on %s: nothing is scheduled",
    async (which) => {
      const n = fakeNotifier();
      await mount(
        { pending: 2, oldest: iso(T0 - H) },
        n.device,
        ACCOUNTS.cashier,
        (env) =>
          env.layer[which].mockImplementation(() => {
            throw new Error("boom");
          }),
      );
      expect(n.scheduled.size).toBe(0);
      expect(n.calls.request).toBe(0);
    },
  );
});
