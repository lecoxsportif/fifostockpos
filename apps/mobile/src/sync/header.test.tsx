import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider, type AppStateSource } from "../auth/provider";
import { ACCOUNTS, T0, makeEnv, seedStore } from "../auth/testing/harness";
import { SYNC_STALE_AFTER_HOURS, SYNC_TICK_MS } from "./constants";
import { SyncHeader } from "./SyncHeader";
import {
  CONNECTED,
  OFFLINE,
  controlLayer,
  failedRow,
} from "./testing/mock-layer";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...a: unknown[]) => mockPush(...a) },
  usePathname: () => "/pos",
}));

const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const METRICS = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 24, left: 0, right: 0, bottom: 0 },
};
const NOW = T0;
const iso = (ms: number) => new Date(ms).toISOString();

/** An app-state source the test can fire. */
function fakeAppState() {
  const handlers = new Set<() => void>();
  const source: AppStateSource = {
    subscribe(on) {
      handlers.add(on);
      return () => handlers.delete(on);
    },
  };
  return { source, fire: () => act(async () => handlers.forEach((h) => h())) };
}

type Env = ReturnType<typeof makeEnv>;
type Controls = ReturnType<typeof controlLayer>;
type Init = Parameters<typeof controlLayer>[1];

async function mount(init: Init = {}, setup?: (c: Controls, env: Env) => void) {
  const env = makeEnv();
  const controls = controlLayer(env, init);
  setup?.(controls, env);
  seedStore(env.store, ACCOUNTS.cashier);
  const appState = fakeAppState();
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AuthProvider
        service={env.service}
        appState={{ subscribe: () => () => {} }}
      >
        <SyncHeader appState={appState.source} />
      </AuthProvider>
    </SafeAreaProvider>,
  );
  return { env, controls, appState, view };
}

const HIDDEN = { includeHiddenElements: true };
const icon = (id: string) => screen.getByTestId(id, HIDDEN);
const maybeIcon = (id: string) => screen.queryByTestId(id, HIDDEN);
const icons = (id: string) => screen.getAllByTestId(id, HIDDEN);
const header = () => screen.findByTestId("sync-header");
const texts = () =>
  screen.queryAllByText(/./).map((n) => [n.props.children].flat(5).join(""));
/** Every 30 s interval the header starts is cleared (the auth service has its own timers). */
function spyIntervals() {
  const set = jest.spyOn(globalThis, "setInterval");
  const clear = jest.spyOn(globalThis, "clearInterval");
  const ours = () =>
    set.mock.calls
      .map((c, i) => [c[1], set.mock.results[i]!.value] as const)
      .filter(([ms]) => ms === SYNC_TICK_MS)
      .map(([, id]) => id);
  return {
    started: () => ours().length,
    expectAllCleared: () => {
      for (const id of ours()) expect(clear).toHaveBeenCalledWith(id);
    },
  };
}
const boom = () => {
  throw new Error("boom");
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockPush.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("A. the header", () => {
  it("A: parts in order, with the accessibility label and hint", async () => {
    await mount({
      status: { ...OFFLINE, lastSyncedAt: new Date(NOW - 5 * MIN) },
      pending: 3,
      failed: [failedRow({ id: "a" }), failedRow({ id: "b" })],
      oldest: iso(NOW - (SYNC_STALE_AFTER_HOURS * H + S)),
    });
    const h = await header();
    expect(texts()).toEqual([
      "Offline",
      "synced 5 min ago",
      "3 waiting to upload",
      "2 failed to upload",
      "Waiting too long",
    ]);
    expect(h.props.accessibilityRole).toBe("link");
    expect(h.props.accessibilityLabel).toBe(
      "Sync status: Offline, synced 5 min ago, 3 waiting to upload, 2 failed to upload, Waiting too long",
    );
    expect(h.props.accessibilityHint).toBe("Opens sync details");
    expect(icon("sync-icon-offline")).toBeTruthy();
    expect(icons("sync-icon-warning")).toHaveLength(2);
  });

  it("A: the plain label, at least 48 dp, no fixed height, wraps, top padding from the safe area", async () => {
    await mount({ pending: 1 });
    const h = await header();
    expect(h.props.accessibilityLabel).toBe(
      "Sync status: Online, never synced, 1 waiting to upload",
    );
    const style = StyleSheet.flatten(h.props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(48);
    expect(style.height).toBeUndefined();
    expect(style.flexWrap).toBe("wrap");
    expect(style.paddingTop).toBe(METRICS.insets.top + 8);
  });

  it("A: the connection and stale parts are polite live regions, the sync time is not", async () => {
    await mount({
      status: { ...CONNECTED, lastSyncedAt: new Date(NOW) },
      pending: 1,
      oldest: iso(NOW - 13 * H),
    });
    await header();
    const live = (t: string) => {
      let n = screen.getByText(t).parent;
      while (n && n.props.testID !== "sync-header") {
        if (n.props.accessibilityLiveRegion)
          return n.props.accessibilityLiveRegion;
        n = n.parent;
      }
      return undefined;
    };
    expect(live("Online")).toBe("polite");
    expect(live("Waiting too long")).toBe("polite");
    expect(live("synced just now")).toBeUndefined();
  });

  it("A: a tap pushes /sync-status", async () => {
    await mount();
    const h = await header();
    await fireEvent.press(h);
    expect(mockPush).toHaveBeenCalledWith("/sync-status");
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("A: pending is absent while unknown, then appears", async () => {
    const { controls } = await mount({ pending: undefined });
    await header();
    expect(screen.queryByText(/waiting to upload/)).toBeNull();
    await controls.pending.emit(2);
    expect(screen.getByText("2 waiting to upload")).toBeTruthy();
  });

  it.each([
    ["watchPendingCount", /waiting to upload/],
    ["failedUploads.watch", /failed to upload/],
    ["watchOldestQueuedAt", /Waiting too long/],
  ])(
    "A: when %s throws only that part is left out, nothing is logged",
    async (member, gone) => {
      const error = jest.spyOn(console, "error").mockImplementation(() => {});
      await mount(
        { pending: 2, failed: [failedRow()], oldest: iso(NOW - 20 * H) },
        (_c, env) => {
          if (member === "watchPendingCount")
            env.layer.watchPendingCount.mockImplementation(boom);
          if (member === "failedUploads.watch")
            env.layer.failedUploads.watch.mockImplementation(boom);
          if (member === "watchOldestQueuedAt")
            env.layer.watchOldestQueuedAt.mockImplementation(boom);
        },
      );
      await header();
      expect(screen.getByText("Online")).toBeTruthy();
      expect(screen.queryByText(gone)).toBeNull();
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    },
  );

  it("A: when the status cannot be read the header says so, is not pressable and has no alert", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await mount({}, (_c, env) => {
      env.layer.status.mockImplementation(boom);
      env.layer.watchStatus.mockImplementation(boom);
    });
    const h = await header();
    expect(screen.getByText("Sync status unavailable")).toBeTruthy();
    expect(h.props.accessibilityRole).toBeUndefined();
    expect(h.props.onPress).toBeUndefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("A: nothing renders without a data layer", async () => {
    await mount({}, (_c, env) => {
      jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
    });
    await act(async () => {});
    expect(screen.queryByTestId("sync-header")).toBeNull();
  });

  it("A: unmounting calls every unsubscribe and leaves no timer", async () => {
    const intervals = spyIntervals();
    const { controls, view } = await mount({ pending: 1 });
    await header();
    await view.unmount();
    for (const c of controls.all()) expect(c.allUnsubscribed()).toBe(true);
    intervals.expectAllCleared();
  });

  it("A: the subscriptions are made once, not on every update", async () => {
    const { controls } = await mount();
    await header();
    await controls.pending.emit(5);
    await controls.emitStatus({ connected: false });
    for (const c of controls.all()) expect(c.subscriptions()).toBe(1);
  });
});

describe("B. online and offline", () => {
  it.each([
    ["connected", { connected: true }, "Online", "sync-icon-online"],
    ["not connected", { connected: false }, "Offline", "sync-icon-offline"],
    [
      "connecting but not connected",
      { connected: false, connecting: true },
      "Offline",
      "sync-icon-offline",
    ],
  ])("B: %s shows %s and its icon", async (_n, patch, text, iconId) => {
    await mount({ status: { ...OFFLINE, ...patch } });
    await header();
    expect(screen.getByText(text)).toBeTruthy();
    expect(icon(iconId)).toBeTruthy();
    expect(
      screen.queryByText(text === "Online" ? "Offline" : "Online"),
    ).toBeNull();
    // Offline is not an error.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("B: the icons hide from screen readers and differ in shape", async () => {
    const { controls } = await mount();
    await header();
    const on = icon("sync-icon-online");
    expect(on.props.accessibilityElementsHidden).toBe(true);
    expect(on.props.importantForAccessibility).toBe("no-hide-descendants");
    const onStyle = StyleSheet.flatten(on.props.style);
    await controls.emitStatus({ connected: false });
    const off = icon("sync-icon-offline");
    expect(off.props.accessibilityElementsHidden).toBe(true);
    expect(StyleSheet.flatten(off.props.style).borderWidth).toBeGreaterThan(0);
    expect(onStyle.borderWidth).toBeUndefined();
  });

  it("B: a change from connected to not and back changes the text with no timers advanced", async () => {
    const { controls } = await mount();
    await header();
    expect(screen.getByText("Online")).toBeTruthy();
    await controls.emitStatus({ connected: false });
    expect(screen.getByText("Offline")).toBeTruthy();
    await controls.emitStatus({ connected: true });
    expect(screen.getByText("Online")).toBeTruthy();
  });

  it("B: on mount the status read by status() shows at once, before any callback", async () => {
    await mount({}, (_c, env) => {
      env.layer.watchStatus.mockImplementation(() => jest.fn()); // never calls back
      env.layer.status.mockImplementation(() => ({ ...OFFLINE }));
    });
    await header();
    expect(screen.getByText("Offline")).toBeTruthy();
  });

  it("B: the header makes no network call", async () => {
    const fetchSpy = jest.fn();
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const { controls } = await mount({ pending: 2, failed: [failedRow()] });
      await header();
      await controls.emitStatus({ connected: false });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("C. sync time", () => {
  it.each([
    [0, "synced just now"],
    [59 * S, "synced just now"],
    [-5 * MIN, "synced just now"],
    [60 * S, "synced 1 min ago"],
    [59 * MIN + 59 * S, "synced 59 min ago"],
    [H, "synced 1 h ago"],
    [24 * H, "synced 1 d ago"],
  ])("C: age %i ms reads %s", async (age, text) => {
    await mount({
      status: { ...CONNECTED, lastSyncedAt: new Date(NOW - age) },
    });
    await header();
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("C: never synced for null and for an invalid date", async () => {
    const { controls } = await mount({
      status: { ...CONNECTED, lastSyncedAt: null },
    });
    await header();
    expect(screen.getByText("never synced")).toBeTruthy();
    await controls.emitStatus({ lastSyncedAt: new Date("nope") });
    expect(screen.getByText("never synced")).toBeTruthy();
  });

  it("C: moves on by itself with the 30 s tick, and a newer lastSyncedAt shows just now at once", async () => {
    const { controls } = await mount({
      status: { ...CONNECTED, lastSyncedAt: new Date(NOW - 4 * MIN - 40 * S) },
    });
    await header();
    expect(screen.getByText("synced 4 min ago")).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(SYNC_TICK_MS);
    });
    expect(screen.getByText("synced 5 min ago")).toBeTruthy();
    await controls.emitStatus({ lastSyncedAt: new Date(Date.now()) });
    expect(screen.getByText("synced just now")).toBeTruthy();
  });

  it("C: returning to the foreground recomputes at once", async () => {
    const { appState } = await mount({
      status: { ...CONNECTED, lastSyncedAt: new Date(NOW) },
    });
    await header();
    jest.setSystemTime(NOW + 10 * MIN); // no timer fires: the app was asleep
    await appState.fire();
    expect(screen.getByText("synced 10 min ago")).toBeTruthy();
  });

  it("C: no timer is left after unmount", async () => {
    const intervals = spyIntervals();
    const { view } = await mount();
    await header();
    expect(intervals.started()).toBe(1);
    await view.unmount();
    intervals.expectAllCleared();
  });
});

describe("D. pending count", () => {
  it.each([
    [0, "Nothing waiting to upload"],
    [1, "1 waiting to upload"],
    [2, "2 waiting to upload"],
    [1250, "1250 waiting to upload"],
  ])("D: %i reads %s", async (n, text) => {
    await mount({ pending: n });
    await header();
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("D: follows live changes", async () => {
    const { controls } = await mount({ pending: 0 });
    await header();
    await controls.pending.emit(4);
    expect(screen.getByText("4 waiting to upload")).toBeTruthy();
    await controls.pending.emit(0);
    expect(screen.getByText("Nothing waiting to upload")).toBeTruthy();
  });
});

describe("E. failed uploads", () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => failedRow({ id: `f${i}` }));

  it.each([
    [0, null],
    [1, "1 failed to upload"],
    [3, "3 failed to upload"],
  ])("E: %i rows", async (n, text) => {
    await mount({ failed: rows(n) });
    await header();
    if (text === null) {
      expect(screen.queryByText(/failed to upload/)).toBeNull();
      expect(maybeIcon("sync-icon-warning")).toBeNull();
    } else {
      expect(screen.getByText(text)).toBeTruthy();
      expect(icon("sync-icon-warning")).toBeTruthy();
    }
  });

  it("E: live, and shown both online and offline", async () => {
    const { controls } = await mount({ failed: [] });
    await header();
    await controls.failed.emit(rows(2));
    expect(screen.getByText("2 failed to upload")).toBeTruthy();
    await controls.emitStatus({ connected: false });
    expect(screen.getByText("2 failed to upload")).toBeTruthy();
    await controls.failed.emit(rows(1));
    expect(screen.getByText("1 failed to upload")).toBeTruthy();
    await controls.failed.emit([]);
    expect(screen.queryByText(/failed to upload/)).toBeNull();
  });
});

describe("F. the stale warning", () => {
  const LIMIT = SYNC_STALE_AFTER_HOURS * H;
  const warn = () => screen.queryByText("Waiting too long");

  it("F: the value 12 is asserted once", () => {
    expect(SYNC_STALE_AFTER_HOURS).toBe(12);
  });

  it.each([
    ["11 h 59 min", LIMIT - MIN, false],
    ["exactly the limit", LIMIT, false],
    ["the limit plus 1 s", LIMIT + S, true],
  ])("F: pending 2 and oldest %s", async (_n, age, shown) => {
    await mount({ pending: 2, oldest: iso(NOW - age) });
    await header();
    expect(warn() !== null).toBe(shown);
    expect(maybeIcon("sync-icon-warning") !== null).toBe(shown);
  });

  it.each([
    ["pending 0 with an old oldest", 0, iso(NOW - 20 * H)],
    ["no oldest", 2, null],
    ["oldest in the future", 2, iso(NOW + 3 * H)],
  ] as const)("F: no warning for %s", async (_n, pending, oldest) => {
    await mount({ pending, oldest });
    await header();
    expect(warn()).toBeNull();
    expect(maybeIcon("sync-icon-warning")).toBeNull();
  });

  it("F: crosses the threshold by itself with the tick", async () => {
    await mount({ pending: 1, oldest: iso(NOW - (LIMIT - 20 * S)) });
    await header();
    expect(warn()).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(SYNC_TICK_MS);
    });
    expect(warn()).not.toBeNull();
  });

  it("F: warns while online too (a queue stuck while connected)", async () => {
    await mount({ status: CONNECTED, pending: 1, oldest: iso(NOW - 13 * H) });
    await header();
    expect(screen.getByText("Online")).toBeTruthy();
    expect(warn()).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("J. privacy", () => {
  it("J: no money, cost, price, margin, stock or email text in any state, and no alert for offline", async () => {
    const { controls } = await mount({
      status: OFFLINE,
      pending: 4,
      failed: [
        failedRow({
          payload: JSON.stringify({ unit_cost: 98765, email: "x@y.z" }),
          errorMessage: "secret server text",
        }),
      ],
      oldest: iso(NOW - 20 * H),
    });
    const h = await header();
    const scan = () => {
      const all = [
        ...texts(),
        h.props.accessibilityLabel as string,
        h.props.accessibilityHint as string,
      ].join("\n");
      expect(all).not.toMatch(/GHS|cost|price|margin|stock|@|98765|secret/i);
    };
    scan();
    await controls.emitStatus({ connected: true });
    scan();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
