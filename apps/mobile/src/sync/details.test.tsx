import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "../auth/provider";
import { ACCOUNTS, T0, makeEnv, seedStore } from "../auth/testing/harness";
import type { SyncNowResult } from "../db";
import { SYNC_STALE_AFTER_HOURS, SYNC_TICK_MS } from "./constants";
import { SyncDetailsScreen } from "./SyncDetailsScreen";
import {
  CONNECTED,
  OFFLINE,
  controlLayer,
  failedRow,
} from "./testing/mock-layer";

const mockRouter = {
  push: jest.fn(),
  back: jest.fn(),
  replace: jest.fn(),
  canGoBack: jest.fn(() => true),
};
jest.mock("expo-router", () => ({
  router: {
    push: (...a: unknown[]) => mockRouter.push(...a),
    back: () => mockRouter.back(),
    replace: (...a: unknown[]) => mockRouter.replace(...a),
    canGoBack: () => mockRouter.canGoBack(),
  },
}));

const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const NOW = T0;
const iso = (ms: number) => new Date(ms).toISOString();
const METRICS = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

type Env = ReturnType<typeof makeEnv>;
type Controls = ReturnType<typeof controlLayer>;
type Init = Parameters<typeof controlLayer>[1];

async function mount(
  init: Init = {},
  opts: {
    who?: typeof ACCOUNTS.cashier;
    setup?: (c: Controls, env: Env) => void;
  } = {},
) {
  const env = makeEnv();
  const controls = controlLayer(env, init);
  opts.setup?.(controls, env);
  seedStore(env.store, opts.who ?? ACCOUNTS.cashier);
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <AuthProvider
        service={env.service}
        appState={{ subscribe: () => () => {} }}
      >
        <SyncDetailsScreen appState={{ subscribe: () => () => {} }} />
      </AuthProvider>
    </SafeAreaProvider>,
  );
  await screen.findByRole("header", { name: "Sync status" });
  return { env, controls, view };
}

const texts = () =>
  screen.queryAllByText(/./).map((n) => [n.props.children].flat(5).join(""));
const button = (name: string) => screen.getByRole("button", { name });
const disabled = (name: string) =>
  button(name).props.accessibilityState?.disabled === true;
const HIDDEN = { includeHiddenElements: true };
const boom = () => {
  throw new Error("boom");
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  for (const m of Object.values(mockRouter)) m.mockClear();
  mockRouter.canGoBack.mockReturnValue(true);
});
afterEach(() => {
  jest.useRealTimers();
});

describe("G. the details screen", () => {
  it("G: content top to bottom with the exact texts (online)", async () => {
    await mount({
      status: { ...CONNECTED, lastSyncedAt: new Date(NOW - 5 * MIN) },
      pending: 3,
      oldest: iso(NOW - 2 * H),
    });
    const list = texts();
    expect(list[0]).toBe("Sync status");
    expect(list[1]).toBe("Online");
    expect(list[2]).toMatch(
      /^Last synced: \d{1,2} [A-Z][a-z]{2} 2026, \d\d:\d\d \(5 min ago\)$/,
    );
    expect(list.slice(3)).toEqual([
      "3 waiting to upload",
      "The oldest has waited 2 h.",
      "Sync now",
      "Back",
    ]);
    expect(screen.getByRole("header", { name: "Sync status" })).toBeTruthy();
    expect(screen.getByTestId("sync-icon-online", HIDDEN)).toBeTruthy();
  });

  it("G: offline adds the offline line and the icon", async () => {
    await mount({ status: OFFLINE });
    expect(texts().slice(0, 3)).toEqual([
      "Sync status",
      "Offline",
      "You are offline. Your work is saved on this phone and is sent when the connection returns.",
    ]);
    expect(texts()).toContain("Last synced: never");
    expect(screen.getByTestId("sync-icon-offline", HIDDEN)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("G: no wait line without anything pending", async () => {
    await mount({ pending: 0, oldest: iso(NOW - 20 * H) });
    expect(texts()).toContain("Nothing waiting to upload");
    expect(screen.queryByText(/oldest has waited/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("G: updates live from its subscriptions with no remount", async () => {
    const { controls } = await mount({ pending: 1 });
    expect(screen.getByText("1 waiting to upload")).toBeTruthy();
    await controls.pending.emit(7);
    expect(screen.getByText("7 waiting to upload")).toBeTruthy();
    await controls.emitStatus({ connected: false });
    expect(screen.getByText("Offline")).toBeTruthy();
    for (const c of controls.all()) expect(c.subscriptions()).toBe(1);
  });

  it("G: Back goes back when there is something behind it", async () => {
    await mount();
    await fireEvent.press(button("Back"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it.each([
    [ACCOUNTS.cashier, "/pos"],
    [ACCOUNTS.buyer, "/intake"],
  ])("G: Back with nothing behind it goes home (%s)", async (who, home) => {
    mockRouter.canGoBack.mockReturnValue(false);
    await mount({}, { who });
    await fireEvent.press(button("Back"));
    expect(mockRouter.replace).toHaveBeenCalledWith(home);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it("G: the unreadable status is said, nothing throws", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await mount(
      {},
      {
        setup: (_c, env) => {
          env.layer.status.mockImplementation(boom);
          env.layer.watchStatus.mockImplementation(boom);
        },
      },
    );
    expect(screen.getByText("Sync status unavailable")).toBeTruthy();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("G: unmounting calls every unsubscribe and leaves no interval", async () => {
    const clear = jest.spyOn(globalThis, "clearInterval");
    const set = jest.spyOn(globalThis, "setInterval");
    const { controls, view } = await mount();
    const ours = set.mock.calls
      .map((c, i) => [c[1], set.mock.results[i]!.value] as const)
      .filter(([ms]) => ms === SYNC_TICK_MS);
    expect(ours).toHaveLength(1);
    await view.unmount();
    for (const c of controls.all()) expect(c.allUnsubscribed()).toBe(true);
    expect(clear).toHaveBeenCalledWith(ours[0]![1]);
  });
});

describe("F. wait text and stale alert in the details", () => {
  const LIMIT = SYNC_STALE_AFTER_HOURS * H;

  it.each([
    [30 * S, "The oldest has waited less than 1 min."],
    [5 * MIN, "The oldest has waited 5 min."],
    [3 * H + 20 * MIN, "The oldest has waited 3 h."],
  ])("F: plain text when not stale (%i ms)", async (age, text) => {
    await mount({ pending: 2, oldest: iso(NOW - age) });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("F: exactly the limit is plain text, one second more is an alert", async () => {
    const { controls } = await mount({
      pending: 2,
      oldest: iso(NOW - LIMIT),
    });
    expect(screen.getByText("The oldest has waited 12 h.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await controls.oldest.emit(iso(NOW - LIMIT - S));
    expect(
      screen.getByRole("alert", {
        name: "Waiting too long. The oldest has waited 12 h.",
      }),
    ).toBeTruthy();
  });

  it("F: days in the alert, and the alert appears by itself with the tick", async () => {
    await mount({ pending: 1, oldest: iso(NOW - 49 * H) });
    expect(
      screen.getByText("Waiting too long. The oldest has waited 2 d."),
    ).toBeTruthy();
  });

  it("F: crosses the threshold by itself", async () => {
    await mount({ pending: 1, oldest: iso(NOW - (LIMIT - 20 * S)) });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(SYNC_TICK_MS);
    });
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("F: oldest in the future is not stale and reads less than 1 min", async () => {
    await mount({ pending: 1, oldest: iso(NOW + 3 * H) });
    expect(
      screen.getByText("The oldest has waited less than 1 min."),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("H. failed uploads list", () => {
  it("H: no heading and no list without failed rows", async () => {
    await mount({ failed: [] });
    expect(screen.queryByText("Failed to upload")).toBeNull();
    expect(screen.queryByTestId(/^sync-failed-/)).toBeNull();
  });

  it("H: one entry per row, newest first, with type, time, reason and code", async () => {
    await mount({
      failed: [
        failedRow({
          id: "old",
          tableName: "refunds",
          failedAt: "2026-11-13T10:00:00.000Z",
          reason: "skipped",
        }),
        failedRow({
          id: "new",
          tableName: "sale_lines",
          failedAt: "2026-11-14T10:00:00.000Z",
          reason: "photo_failed",
          errorCode: "23505",
        }),
        failedRow({
          id: "bad",
          tableName: "mystery",
          failedAt: "not a date",
          reason: "weird" as never,
        }),
      ],
    });
    expect(
      screen.getByRole("header", { name: "Failed to upload" }),
    ).toBeTruthy();
    const entries = screen.getAllByTestId(/^sync-failed-/);
    expect(entries.map((e) => e.props.testID)).toEqual([
      "sync-failed-new",
      "sync-failed-old",
      "sync-failed-bad",
    ]);
    const within_ = (id: string) =>
      within(screen.getByTestId(`sync-failed-${id}`))
        .getAllByText(/./)
        .map((n) => [n.props.children].flat(5).join(""));
    expect(within_("new")).toEqual([
      "Sale line",
      expect.stringMatching(/^\d{1,2} Nov 2026, \d\d:\d\d$/),
      "The photo could not be uploaded.",
      "Error code: 23505",
    ]);
    expect(within_("old")).toEqual([
      "Refund",
      expect.stringMatching(/^13 Nov 2026, \d\d:\d\d$/),
      "Not sent because the record before it was refused.",
    ]);
    expect(within_("bad")).toEqual([
      "Record",
      "Date unknown",
      "This record could not be uploaded.",
    ]);
  });

  it("H: every row of the layer is shown, and it follows live changes", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      failedRow({ id: `r${i}` }),
    );
    const { controls } = await mount({ failed: rows });
    expect(screen.getAllByTestId(/^sync-failed-/)).toHaveLength(5);
    await controls.failed.emit(rows.slice(0, 2));
    expect(screen.getAllByTestId(/^sync-failed-/)).toHaveLength(2);
    await controls.failed.emit([]);
    expect(screen.queryByText("Failed to upload")).toBeNull();
  });

  it("H: privacy, no payload, server message, record id, amount or email anywhere", async () => {
    await mount({
      failed: [
        failedRow({
          payload: JSON.stringify({
            unit_cost: 98765,
            total_paid: 98765,
            email: "x@y.z",
          }),
          errorMessage: "secret server text",
          recordId: "abc-123",
        }),
      ],
    });
    const labels = screen
      .queryAllByText(/./)
      .map((n) => String(n.props.accessibilityLabel ?? ""));
    const everything = [...texts(), ...labels].join("\n");
    for (const forbidden of ["98765", "x@y.z", "secret server text", "abc-123"])
      expect(everything).not.toContain(forbidden);
  });

  it("H: a Buyer gets the pointer and the My submissions button, no retry or dismiss", async () => {
    await mount({ failed: [failedRow()] }, { who: ACCOUNTS.buyer });
    expect(
      screen.getByText("To retry or dismiss, open My submissions."),
    ).toBeTruthy();
    await fireEvent.press(button("My submissions"));
    expect(mockRouter.push).toHaveBeenCalledWith("/intake/submissions");
    expect(screen.queryByRole("button", { name: /retry|dismiss/i })).toBeNull();
  });

  it("H: a Cashier gets no pointer and no retry or dismiss", async () => {
    await mount({ failed: [failedRow()] }, { who: ACCOUNTS.cashier });
    expect(screen.queryByText(/To retry or dismiss/)).toBeNull();
    expect(screen.queryByRole("button", { name: "My submissions" })).toBeNull();
    expect(screen.queryByRole("button", { name: /retry|dismiss/i })).toBeNull();
  });

  it("H: a Buyer without failed rows gets no pointer", async () => {
    await mount({ failed: [] }, { who: ACCOUNTS.buyer });
    expect(screen.queryByText(/To retry or dismiss/)).toBeNull();
  });
});

describe("I. Sync now", () => {
  const resolved = (r: SyncNowResult) => async (env: Env) => {
    env.layer.syncNow.mockResolvedValue(r);
  };

  it("I: enabled when connected and idle, at least 48 dp, label equals text", async () => {
    await mount();
    const b = button("Sync now");
    expect(b.props.accessibilityState.disabled).toBe(false);
    expect(StyleSheet.flatten(b.props.style).minHeight).toBeGreaterThanOrEqual(
      48,
    );
    expect(screen.queryByText("Connect to the internet to sync.")).toBeNull();
  });

  it("I: offline disables it, says why, and pressing calls nothing", async () => {
    const { env } = await mount({ status: OFFLINE });
    expect(disabled("Sync now")).toBe(true);
    expect(screen.getByText("Connect to the internet to sync.")).toBeTruthy();
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(env.layer.syncNow).not.toHaveBeenCalled();
  });

  it.each([
    ["uploading", { uploading: true }],
    ["downloading", { downloading: true }],
  ])(
    "I: while the status says %s it reads Syncing... and is disabled",
    async (_n, patch) => {
      const { controls } = await mount();
      await controls.emitStatus(patch);
      expect(screen.getByText("Syncing...")).toBeTruthy();
      expect(disabled("Syncing...")).toBe(true);
      await controls.emitStatus({ uploading: false, downloading: false });
      expect(screen.getByText("Sync now")).toBeTruthy();
    },
  );

  it("I: while running it reads Syncing..., a double tap calls syncNow once", async () => {
    let finish!: (r: SyncNowResult) => void;
    const { env } = await mount(
      {},
      {
        setup: (_c, e) =>
          e.layer.syncNow.mockImplementation(
            () => new Promise<SyncNowResult>((res) => (finish = res)),
          ),
      },
    );
    await fireEvent.press(button("Sync now"));
    await fireEvent.press(button("Syncing..."));
    await fireEvent.press(button("Syncing..."));
    await act(async () => {});
    expect(env.layer.syncNow).toHaveBeenCalledTimes(1);
    expect(disabled("Syncing...")).toBe(true);
    await act(async () => finish({ kind: "done", pending: 0 }));
    expect(screen.getByText("Sync now")).toBeTruthy();
  });

  it.each([
    [
      { kind: "done", pending: 0 },
      "Sync complete. Nothing is waiting to upload.",
      false,
    ],
    [
      { kind: "done", pending: 3 },
      "Sync complete. 3 still waiting to upload.",
      false,
    ],
    [
      { kind: "offline" },
      "You are offline. Connect to the internet and try again.",
      false,
    ],
    [
      { kind: "failed" },
      "Sync failed. Check the connection and try again.",
      true,
    ],
    [
      { kind: "timeout" },
      "Sync is taking longer than 30 s. It keeps trying in the background.",
      false,
    ],
  ] as [SyncNowResult, string, boolean][])(
    "I: result %j shows its text",
    async (result, text, isAlert) => {
      const { env } = await mount(
        {},
        { setup: (_c, e) => void resolved(result)(e) },
      );
      await fireEvent.press(button("Sync now"));
      await act(async () => {});
      const line = screen.getByText(text);
      expect(line).toBeTruthy();
      expect(env.layer.syncNow).toHaveBeenCalledTimes(1);
      if (isAlert)
        expect(screen.getByRole("alert", { name: text })).toBeTruthy();
      else {
        expect(screen.queryByRole("alert")).toBeNull();
        expect(line.props.accessibilityLiveRegion).toBe("polite");
      }
    },
  );

  it("I: a rejected promise reads as failed and nothing throws", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    await mount(
      {},
      {
        setup: (_c, e) => e.layer.syncNow.mockRejectedValue(new Error("boom")),
      },
    );
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(
      screen.getByRole("alert", {
        name: "Sync failed. Check the connection and try again.",
      }),
    ).toBeTruthy();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("I: the result stays until the next press, which clears it", async () => {
    let finish!: (r: SyncNowResult) => void;
    const { env } = await mount(
      {},
      {
        setup: (_c, e) => void resolved({ kind: "done", pending: 0 })(e),
      },
    );
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(screen.getByText(/^Sync complete/)).toBeTruthy();
    env.layer.syncNow.mockImplementation(
      () => new Promise<SyncNowResult>((res) => (finish = res)),
    );
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(screen.queryByText(/^Sync complete/)).toBeNull();
    await act(async () => finish({ kind: "failed" }));
    expect(screen.getByText(/^Sync failed/)).toBeTruthy();
  });

  it("I: leaving while it runs, then resolving, logs nothing", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    let finish!: (r: SyncNowResult) => void;
    const { view } = await mount(
      {},
      {
        setup: (_c, e) =>
          e.layer.syncNow.mockImplementation(
            () => new Promise<SyncNowResult>((res) => (finish = res)),
          ),
      },
    );
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    await view.unmount();
    await act(async () => finish({ kind: "done", pending: 1 }));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("I: pressing calls only syncNow, no write member of the layer", async () => {
    const { env } = await mount(
      {},
      {
        setup: (_c, e) => void resolved({ kind: "done", pending: 0 })(e),
      },
    );
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(env.layer.syncNow).toHaveBeenCalledTimes(1);
    // The mock layer has no other write member (shifts, sales, refunds, submissions
    // are not defined for writes); the UI also must not connect or clear on its own.
    const connects = env.layer.connect.mock.calls.length;
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    expect(env.layer.connect.mock.calls.length).toBe(connects);
    expect(env.layer.clearLocalData).not.toHaveBeenCalled();
  });

  it("I and B: the details make no network call", async () => {
    const fetchSpy = jest.fn();
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      await mount({ pending: 2, failed: [failedRow()] });
      await fireEvent.press(button("Sync now"));
      await act(async () => {});
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("J. privacy and design rules", () => {
  it("J: no money, cost, price, margin, stock, email or id text over several states", async () => {
    const { controls, env } = await mount({
      status: OFFLINE,
      pending: 4,
      failed: [
        failedRow({
          payload: JSON.stringify({ unit_cost: 98765 }),
          errorMessage: "secret server text",
          recordId: "abc-123",
        }),
      ],
      oldest: iso(NOW - 20 * H),
    });
    const scan = () => {
      const labels = screen
        .queryAllByText(/./)
        .map((n) => String(n.props.accessibilityLabel ?? ""));
      expect([...texts(), ...labels].join("\n")).not.toMatch(
        /GHS|cost|price|margin|stock|@|98765|secret|abc-123/i,
      );
    };
    scan();
    await controls.emitStatus({ connected: true });
    scan();
    env.layer.syncNow.mockResolvedValue({ kind: "done", pending: 3 });
    await fireEvent.press(button("Sync now"));
    await act(async () => {});
    scan();
  });

  it("J: touch targets and roles", async () => {
    await mount({ failed: [failedRow()] }, { who: ACCOUNTS.buyer });
    for (const name of ["Sync now", "Back", "My submissions"])
      expect(
        StyleSheet.flatten(button(name).props.style).minHeight,
      ).toBeGreaterThanOrEqual(48);
    expect(screen.getByRole("header", { name: "Sync status" })).toBeTruthy();
  });
});
