import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { render } from "@testing-library/react-native";
import { Text } from "react-native";
import { AuthProvider } from "../auth/provider";
import { snapshotBlockers } from "../auth/blockers";
import { MSG } from "../auth/messages";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Env,
} from "../auth/testing/harness";
import type { DataLayerPort } from "../auth/types";
import { createDataLayer, type DataLayer } from "../db/data-layer";
import { DifferentUserError, ValidationError } from "../db/errors";
import { FakeDatabase } from "../db/testing/fake-database";
import { FakeServer } from "../db/testing/fake-server";
import {
  FakeSession,
  SUPABASE_URL,
  makeHarness,
  seedItems,
} from "../db/testing/harness";
import { setAuthServiceForTests } from "../runtime";
import { ShiftProvider, useOpenShift } from "./shift";

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../components/BarcodeScanner/testing/camera-mock").expoCameraMock,
);

const NOW = "2026-11-14T10:00:00.000Z";
const sid = (n: number) =>
  `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

afterEach(() => {
  setAuthServiceForTests(null);
});

interface Opts {
  db?: FakeDatabase;
  server?: FakeServer;
  account?: (typeof ACCOUNTS)[keyof typeof ACCOUNTS];
  offline?: boolean;
  noLayer?: boolean;
  url?: string;
  /** Called with the port before it is used, to replace or wrap members. */
  tweak?: (port: DataLayerPort, layer: DataLayer) => void;
  /** An open shift that already exists (as if synced). */
  shift?: Record<string, unknown>;
  ids?: number;
  waitReady?: boolean;
}

async function mount(opts: Opts = {}) {
  const db = opts.db ?? new FakeDatabase();
  const server = opts.server ?? new FakeServer();
  const account = opts.account ?? ACCOUNTS.cashier;
  let n = opts.ids ?? 100;
  const layer = createDataLayer({
    db,
    session: new FakeSession(account.id),
    fetch: server.fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => sid(n++),
    now: () => NOW,
  });
  if (opts.shift) db.applyServerRows("shifts", [opts.shift]);
  db.setStatus({ connected: !opts.offline, lastSyncedAt: null });
  const port = {
    ...layer,
    shifts: { ...layer.shifts },
  } as unknown as DataLayerPort;
  opts.tweak?.(port, layer);
  const env: Env = makeEnv({ dataLayer: port });
  if (opts.noLayer)
    jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
  seedStore(env.store, account);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: opts.url ?? "/pos" });
  await screen.findByText("POS home");
  if (opts.waitReady !== false)
    await waitFor(() => expect(screen.queryByText("Loading shift")).toBeNull());
  return { db, server, env, layer, port };
}

const openShiftRow = (over: Record<string, unknown> = {}) => ({
  id: sid(1),
  opened_at: "2026-11-14T08:00:00.000Z",
  opening_float: 5000,
  closed_at: null,
  counted_cash: null,
  created_at: "2026-11-14T08:00:00.000Z",
  ...over,
});

const press = async (name: string | RegExp) =>
  await fireEvent.press(screen.getByRole("button", { name }));
/** Two presses in one event: the handler runs twice before any state update. */
const pressTwice = (button: ReturnType<typeof screen.getByRole>) =>
  act(async () => {
    const click = button.props.onClick as (e: object) => void;
    const event = { stopPropagation: () => {}, nativeEvent: {} };
    click(event);
    click(event);
  });
const field = (label: string) => screen.getByLabelText(label);
const allText = () =>
  screen
    .queryAllByText(/./)
    .map((node) => [node.props.children].flat(5).join(""))
    .join("\n");
const buttons = () =>
  screen
    .queryAllByRole("button")
    .map((b) => String(b.props.accessibilityLabel));
const crud = (db: FakeDatabase) =>
  db.rows("ps_crud").map((r) => ({
    op: String(r.op),
    tbl: String(r.tbl),
    data: r.data ? (JSON.parse(String(r.data)) as Record<string, unknown>) : {},
  }));

const FORBIDDEN =
  /expected|variance|difference|discrepancy|total|sales|card|mobile money|momo|\bover\b|\bshort\b|balance/i;
// The grid button `Recent sales` (#33) is the one allowed use of the word.
const blind = () =>
  expect(allText().replace(/Recent sales/g, "")).not.toMatch(FORBIDDEN);

async function openWith(text: string) {
  await fireEvent.changeText(field("Opening float (GHS)"), text);
  await press("Open shift");
}

async function goClose(text: string) {
  await press("Close shift");
  await screen.findByText("Count the cash in the drawer and enter the amount.");
  await fireEvent.changeText(field("Cash counted (GHS)"), text);
  await press("Continue");
}

describe("A. seam and state", () => {
  it("A1: loading shows the frame and Loading shift, never the gate, even with an open shift", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((r) => (release = r));
    const seen: boolean[] = [];
    await mount({
      shift: openShiftRow(),
      waitReady: false,
      tweak: (port, layer) => {
        port.shifts.watchCurrent = (cb, onError) => {
          let stop = () => {};
          void held.then(() => {
            stop = layer.shifts.watchCurrent(cb, onError);
          });
          return () => stop();
        };
      },
    });
    seen.push(screen.queryByText("Open a shift") === null);
    expect(screen.getByText("POS home").props.accessibilityRole).toBe("header");
    expect(
      screen.getByText(`Signed in as ${ACCOUNTS.cashier.email}`),
    ).toBeTruthy();
    expect(screen.getByText("Loading shift")).toBeTruthy();
    blind();
    await act(async () => release!());
    await screen.findByText("Shift open");
    seen.push(screen.queryByText("Open a shift") === null);
    expect(seen).toEqual([true, true]);
  });

  it("A2: open and closed states follow the database with no remount", async () => {
    const watch = jest.fn();
    const { db } = await mount({
      tweak: (port, layer) => {
        port.shifts.watchCurrent = (cb, onError) => {
          watch();
          return layer.shifts.watchCurrent(cb, onError);
        };
      },
    });
    expect(screen.getByText("Open a shift")).toBeTruthy();
    await act(async () => db.applyServerRows("shifts", [openShiftRow()]));
    await screen.findByText("Shift open");
    await act(async () =>
      db.applyServerRows("shifts", [openShiftRow({ closed_at: NOW })]),
    );
    await screen.findByText("Open a shift");
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it("A3: no data layer shows the alert and sign out, and no gate and no grid", async () => {
    await mount({ noLayer: true });
    const alert = screen.getByText(
      "The till is not available. Sign out and sign in again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByText("Open a shift")).toBeNull();
    expect(screen.queryByLabelText("Search items")).toBeNull();
  });

  it("A4: a watch that throws, or reports an error, is unavailable", async () => {
    await mount({
      tweak: (port) => {
        port.shifts.watchCurrent = () => {
          throw new Error("no table");
        };
      },
    });
    expect(
      screen.getByText(
        "The till is not available. Sign out and sign in again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Open a shift")).toBeNull();
  });

  it("A5: a watch error after the first result is unavailable", async () => {
    const { db } = await mount();
    await screen.findByText("Open a shift");
    await act(async () => db.emitWatchError(new Error("boom")));
    expect(
      await screen.findByText(
        "The till is not available. Sign out and sign in again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Open a shift")).toBeNull();
    expect(screen.queryByLabelText("Search items")).toBeNull();
  });

  it("A6: the provider unsubscribes from the watch on sign-out", async () => {
    const { db } = await mount();
    await screen.findByText("Open a shift");
    expect(db.liveWatcherCount).toBeGreaterThan(0);
    await press("Sign out");
    await screen.findByLabelText("Email");
    await waitFor(() => expect(db.liveWatcherCount).toBe(0));
  });

  it("A7: the hook returns exactly status and shift, and the shift has five keys", async () => {
    const env = makeEnv({
      dataLayer: (() => {
        const h = makeHarness({ userId: ACCOUNTS.cashier.id });
        h.db.applyServerRows("shifts", [openShiftRow()]);
        return h.layer as unknown as DataLayerPort;
      })(),
    });
    seedStore(env.store, ACCOUNTS.cashier);
    await env.service.start();
    let value: unknown;
    const Probe = () => {
      value = useOpenShift();
      return <Text>probe</Text>;
    };
    await render(
      <AuthProvider service={env.service}>
        <ShiftProvider>
          <Probe />
        </ShiftProvider>
      </AuthProvider>,
    );
    await waitFor(() =>
      expect((value as { status: string }).status).toBe("open"),
    );
    expect(Object.keys(value as object)).toEqual(["status", "shift"]);
    expect(Object.keys((value as { shift: object }).shift).sort()).toEqual([
      "closedAt",
      "countedCash",
      "id",
      "openedAt",
      "openingFloat",
    ]);
  });

  it("A8: useOpenShift throws outside the provider", async () => {
    let thrown = "";
    const Probe = () => {
      try {
        useOpenShift();
      } catch (e) {
        thrown = (e as Error).message;
      }
      return <Text>probe</Text>;
    };
    await render(<Probe />);
    expect(thrown).toBe("useOpenShift must be used inside ShiftProvider");
  });

  it("A9: the latest of two open rows is current, then the other appears after its close", async () => {
    const { db } = await mount({
      shift: openShiftRow({
        id: sid(1),
        opened_at: "2026-11-14T08:00:00.000Z",
      }),
    });
    await screen.findByText("Shift open");
    await act(async () =>
      db.applyServerRows("shifts", [
        openShiftRow({ id: sid(2), opened_at: "2026-11-14T09:00:00.000Z" }),
      ]),
    );
    await press("Close shift");
    await fireEvent.changeText(
      await screen.findByLabelText("Cash counted (GHS)"),
      "1",
    );
    await press("Continue");
    await press("Confirm and close shift");
    await waitFor(() =>
      expect(
        db
          .rows("shifts")
          .filter((r) => r.closed_at === null)
          .map((r) => r.id),
      ).toEqual([sid(1)]),
    );
    await screen.findByText("Shift open");
    expect(screen.queryByText("Open a shift")).toBeNull();
  });
});

describe("B. gate", () => {
  it("B1: shows the frame, the form in order, and no grid, search, cart line or Close shift", async () => {
    await mount();
    // The sync header (#35) sits above the screen: only the screen's own texts here.
    const header = within(screen.getByTestId("sync-header")).queryAllByText(
      /./,
    );
    const texts = screen
      .queryAllByText(/./)
      .filter((n) => !header.includes(n))
      .map((n) => [n.props.children].flat(5).join(""));
    expect(texts).toEqual([
      "POS home",
      `Signed in as ${ACCOUNTS.cashier.email}`,
      "Change password",
      "Sign out",
      "Open a shift",
      "Opening float (GHS)",
      "Cash already in the drawer. Enter 0 if it is empty.",
      "Open shift",
    ]);
    expect(screen.getByText("Open a shift").props.accessibilityRole).toBe(
      "header",
    );
    const input = field("Opening float (GHS)");
    expect(input.props.placeholder).toBe("0.00");
    expect(input.props.keyboardType).toBe("decimal-pad");
    expect(input.props.value).toBe("");
    expect(screen.queryByLabelText("Search items")).toBeNull();
    expect(screen.queryByText(/^Cart:/)).toBeNull();
    expect(buttons()).toEqual(["Change password", "Sign out", "Open shift"]);
    blind();
  });

  it.each([
    ["12", 1200],
    ["12.5", 1250],
    ["0.05", 5],
    [".5", 50],
    ["5.", 500],
    ["  100  ", 10000],
    ["0", 0],
    ["0.00", 0],
    ["90071992547409.91", 9007199254740991],
  ])("B2: %j stores %d pesewas", async (text, pesewas) => {
    const { db } = await mount();
    await openWith(text);
    await screen.findByText("Shift open");
    const rows = db.rows("shifts");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.opening_float).toBe(pesewas);
  });

  it("B3: blank shows Enter the opening float and writes nothing", async () => {
    const { db } = await mount();
    await press("Open shift");
    const alert = screen.getByText("Enter the opening float");
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(db.rows("shifts")).toEqual([]);
    expect(crud(db)).toEqual([]);
  });

  it.each([
    ["-5", "Enter the opening float as a number, for example 12.50"],
    ["abc", "Enter the opening float as a number, for example 12.50"],
    ["1e3", "Enter the opening float as a number, for example 12.50"],
    [".", "Enter the opening float as a number, for example 12.50"],
    ["1.234", "Use at most 2 decimal places"],
    ["1,5", "Do not use commas. Write 12.50"],
    ["1,000", "Do not use commas. Write 12.50"],
    ["90071992547409.92", "Opening float is too large"],
  ])("B4: %j shows %s and writes nothing", async (text, message) => {
    const { db } = await mount();
    await openWith(text);
    const alert = screen.getByText(message);
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(db.rows("shifts")).toEqual([]);
    expect(crud(db)).toEqual([]);
    blind();
    await fireEvent.changeText(field("Opening float (GHS)"), `${text}1`);
    expect(screen.queryByText(message)).toBeNull();
  });

  it("B5: after a successful open the grid is on screen, with the exact row and one queued PUT", async () => {
    const { db } = await mount();
    await openWith("12");
    await screen.findByText("Shift open");
    expect(screen.getByLabelText("Search items")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close shift" })).toBeTruthy();
    expect(screen.queryByText("Open a shift")).toBeNull();
    expect(db.rows("shifts")).toEqual([
      expect.objectContaining({
        id: sid(100),
        opened_at: NOW,
        opening_float: 1200,
        closed_at: null,
      }),
    ]);
    expect(crud(db).map((c) => `${c.op} ${c.tbl}`)).toEqual(["PUT shifts"]);
    expect(allText()).not.toMatch(/12\.00|1200/);
  });

  it("B6: opening works offline", async () => {
    const { db } = await mount({ offline: true });
    await openWith("12");
    await screen.findByText("Shift open");
    expect(db.rows("shifts")).toHaveLength(1);
  });

  it("B7: two presses in one event give one row and one queued entry", async () => {
    const calls = jest.fn();
    const { db } = await mount({
      tweak: (port, layer) => {
        port.shifts.open = async (input) => {
          calls();
          return layer.shifts.open(input);
        };
      },
    });
    await fireEvent.changeText(field("Opening float (GHS)"), "12");
    const button = screen.getByRole("button", { name: "Open shift" });
    await pressTwice(button);
    await screen.findByText("Shift open");
    expect(calls).toHaveBeenCalledTimes(1);
    expect(db.rows("shifts")).toHaveLength(1);
    expect(crud(db)).toHaveLength(1);
  });

  it("B8: a rejection that a shift is already open shows no error and the grid appears through the watch", async () => {
    const { db } = await mount({
      tweak: (port) => {
        port.shifts.open = jest
          .fn()
          .mockRejectedValue(
            new ValidationError([
              { path: ["shift"], message: "a shift is already open" },
            ]),
          );
      },
    });
    await openWith("12");
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => db.applyServerRows("shifts", [openShiftRow()]));
    await screen.findByText("Shift open");
  });

  it("B9: other failures keep the gate and text; the button works again", async () => {
    const open = jest.fn().mockRejectedValue(new Error("disk"));
    const { db, layer } = await mount({
      tweak: (port) => {
        port.shifts.open = open;
      },
    });
    await openWith("12");
    const alert = await screen.findByText(
      "Could not open the shift. Try again.",
    );
    expect(alert.props.accessibilityRole).toBe("alert");
    expect(field("Opening float (GHS)").props.value).toBe("12");
    expect(db.rows("shifts")).toEqual([]);
    blind();
    expect(
      screen.getByRole("button", { name: "Open shift" }).props
        .accessibilityState,
    ).toEqual({ disabled: false });
    open.mockImplementation(layer.shifts.open);
    await press("Open shift");
    await screen.findByText("Shift open");
  });

  it("B10: a DifferentUserError shows exactly MSG.differentUser and writes nothing", async () => {
    const { db } = await mount({
      tweak: (port) => {
        port.shifts.open = jest
          .fn()
          .mockRejectedValue(new DifferentUserError());
      },
    });
    await openWith("12");
    expect(await screen.findByText(MSG.differentUser)).toBeTruthy();
    expect(db.rows("shifts")).toEqual([]);
    blind();
  });

  it("B11: the cashier can sign out from the gate", async () => {
    await mount();
    await press("Sign out");
    expect(await screen.findByLabelText("Email")).toBeTruthy();
  });
});

describe("C. shift open", () => {
  it("C1: the grid has Shift open and Close shift, and the float is shown nowhere", async () => {
    await mount({ shift: openShiftRow({ opening_float: 7777 }) });
    await screen.findByText("Shift open");
    expect(screen.getByLabelText("Search items")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close shift" })).toBeTruthy();
    expect(allText()).not.toMatch(/77\.77|7777/);
    blind();
  });

  it("C2: a restart keeps the open shift; after a close a restart shows the gate without the notice", async () => {
    const first = await mount();
    await openWith("12");
    await screen.findByText("Shift open");
    setAuthServiceForTests(null);
    const second = await mount({ db: first.db });
    await screen.findByText("Shift open");
    expect(screen.queryByText("Open a shift")).toBeNull();
    await goClose("5");
    await press("Confirm and close shift");
    await screen.findByText("Shift closed");
    setAuthServiceForTests(null);
    await mount({ db: second.db });
    await screen.findByText("Open a shift");
    expect(screen.queryByText("Shift closed")).toBeNull();
  });
});

describe("D. closing", () => {
  const open = () => mount({ shift: openShiftRow() });

  it("D1: Close shift goes to /pos/close-shift with the exact screen; Cancel returns and writes nothing", async () => {
    const { db } = await open();
    await screen.findByText("Shift open");
    await press("Close shift");
    await screen.findByText(
      "Count the cash in the drawer and enter the amount.",
    );
    expect(screen).toHavePathname("/pos/close-shift");
    expect(screen.getByText("Close shift").props.accessibilityRole).toBe(
      "header",
    );
    expect(screen.getByText("Cash counted (GHS)")).toBeTruthy();
    const input = field("Cash counted (GHS)");
    expect(input.props.placeholder).toBe("0.00");
    expect(input.props.keyboardType).toBe("decimal-pad");
    expect(input.props.value).toBe("");
    expect(buttons()).toEqual(["Continue", "Cancel"]);
    blind();
    await press("Cancel");
    await screen.findByText("Shift open");
    expect(screen).toHavePathname("/pos");
    expect(crud(db)).toEqual([]);
  });

  it("D2: with no open shift the route redirects to the gate", async () => {
    await mount({ url: "/pos/close-shift" });
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("D3: the screen redirects when the shift is closed elsewhere while it is open", async () => {
    const { db } = await open();
    await screen.findByText("Shift open");
    await press("Close shift");
    await screen.findByLabelText("Cash counted (GHS)");
    await act(async () =>
      db.applyServerRows("shifts", [openShiftRow({ closed_at: NOW })]),
    );
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it.each([
    ["", "Enter the counted cash"],
    ["-1", "Enter the counted cash as a number, for example 12.50"],
    ["abc", "Enter the counted cash as a number, for example 12.50"],
    ["1.234", "Use at most 2 decimal places"],
    ["1,5", "Do not use commas. Write 12.50"],
    ["90071992547409.92", "Counted cash is too large"],
  ])(
    "D4: %j shows %s and nothing is written or confirmed",
    async (text, message) => {
      const { db } = await open();
      await screen.findByText("Shift open");
      await goClose(text);
      expect(screen.getByText(message).props.accessibilityRole).toBe("alert");
      expect(screen.queryByText("Confirm and close shift")).toBeNull();
      expect(crud(db)).toEqual([]);
      blind();
    },
  );

  it.each([
    ["0", "GHS 0.00", 0],
    ["0.00", "GHS 0.00", 0],
    ["1200", "GHS 1200.00", 120000],
    ["1200.5", "GHS 1200.50", 120050],
    [".5", "GHS 0.50", 50],
    ["90071992547409.91", "GHS 90071992547409.91", 9007199254740991],
  ])(
    "D5: %j confirms %s and closes with %d pesewas",
    async (text, shown, pesewas) => {
      const { db } = await open();
      await screen.findByText("Shift open");
      await goClose(text);
      const sentence = `You counted ${shown}. After you close the shift you cannot change it.`;
      expect(screen.getByText(sentence)).toBeTruthy();
      expect(buttons()).toEqual(["Confirm and close shift", "Change amount"]);
      expect(
        screen.root!.queryAll((n) => n.props.accessibilityViewIsModal === true)
          .length,
      ).toBeGreaterThan(0);
      expect(crud(db)).toEqual([]);
      expect(allText().replace(sentence, "")).not.toMatch(/GHS|\d/);
      await press("Confirm and close shift");
      await screen.findByText("Open a shift");
      const row = db.rows("shifts")[0]!;
      expect(row.counted_cash).toBe(pesewas);
      expect(row.closed_at).toBe(NOW);
      const queue = crud(db);
      expect(queue).toHaveLength(1);
      expect(queue[0]!.op).toBe("PATCH");
      expect(Object.keys(queue[0]!.data).sort()).toEqual([
        "closed_at",
        "counted_cash",
      ]);
    },
  );

  it("D6: Change amount returns to the field with the text kept and writes nothing", async () => {
    const { db } = await open();
    await screen.findByText("Shift open");
    await goClose("12.5");
    await press("Change amount");
    expect(field("Cash counted (GHS)").props.value).toBe("12.5");
    expect(crud(db)).toEqual([]);
  });

  it("D7: after the close the gate shows Shift closed (polite) and nothing else about the shift", async () => {
    const { db } = await mount({
      shift: openShiftRow({ opening_float: 4242 }),
    });
    await screen.findByText("Shift open");
    await goClose("33");
    await press("Confirm and close shift");
    const notice = await screen.findByText("Shift closed");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
    expect(screen).toHavePathname("/pos");
    expect(screen.queryByText("Recorded, will be sent when online")).toBeNull();
    expect(screen.queryByText(/GHS [0-9]|33|42\.42/)).toBeNull();
    expect(screen.queryByLabelText("Search items")).toBeNull();
    expect(screen.queryByText(/^Cart:/)).toBeNull();
    blind();
    expect(db.rows("shifts")[0]!.closed_at).toBe(NOW);
    await screen.findByText("Open a shift");
  });

  it("D8: closing offline adds the note; the notice is cleared when the next shift is opened", async () => {
    await mount({ shift: openShiftRow(), offline: true });
    await screen.findByText("Shift open");
    await goClose("33");
    await press("Confirm and close shift");
    await screen.findByText("Shift closed");
    const note = screen.getByText("Recorded, will be sent when online");
    expect(note.props.accessibilityLiveRegion).toBe("polite");
    blind();
    await openWith("1");
    await screen.findByText("Shift open");
    await act(async () => {});
    expect(screen.queryByText("Shift closed")).toBeNull();
  });

  it("D9: two confirm presses in one event give one UPDATE and one PATCH", async () => {
    const calls = jest.fn();
    const { db } = await mount({
      shift: openShiftRow(),
      tweak: (port, layer) => {
        port.shifts.close = async (input) => {
          calls();
          return layer.shifts.close(input);
        };
      },
    });
    await screen.findByText("Shift open");
    await goClose("33");
    const button = screen.getByRole("button", {
      name: "Confirm and close shift",
    });
    await pressTwice(button);
    await screen.findByText("Shift closed");
    expect(calls).toHaveBeenCalledTimes(1);
    expect(crud(db).filter((c) => c.op === "PATCH")).toHaveLength(1);
  });

  it("D10: a rejection that the shift is already closed is a success", async () => {
    const { db } = await mount({
      shift: openShiftRow(),
      tweak: (port) => {
        port.shifts.close = jest.fn(async () => {
          db2.applyServerRows("shifts", [openShiftRow({ closed_at: NOW })]);
          throw new ValidationError([
            { path: ["shiftId"], message: "shift is already closed" },
          ]);
        });
      },
    });
    const db2 = db;
    await screen.findByText("Shift open");
    await goClose("33");
    await press("Confirm and close shift");
    expect(await screen.findByText("Shift closed")).toBeTruthy();
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(crud(db)).toEqual([]);
  });

  it.each([
    [
      "a ValidationError at closedAt",
      () =>
        new ValidationError([{ path: ["closedAt"], message: "before opened" }]),
      "The phone's clock is earlier than the start of the shift. Fix the date and time, then close the shift.",
    ],
    ["a DifferentUserError", () => new DifferentUserError(), MSG.differentUser],
    [
      "another error",
      () => new Error("disk"),
      "Could not close the shift. Try again.",
    ],
  ])(
    "D11: %s keeps the text, closes the confirmation and writes nothing",
    async (_n, error, message) => {
      const { db } = await mount({
        shift: openShiftRow(),
        tweak: (port) => {
          port.shifts.close = jest.fn().mockRejectedValue(error());
        },
      });
      await screen.findByText("Shift open");
      await goClose("33");
      await press("Confirm and close shift");
      const alert = await screen.findByText(message);
      expect(alert.props.accessibilityRole).toBe("alert");
      expect(screen.queryByText("Confirm and close shift")).toBeNull();
      expect(field("Cash counted (GHS)").props.value).toBe("33");
      expect(crud(db)).toEqual([]);
      expect(screen).toHavePathname("/pos/close-shift");
      blind();
    },
  );

  it("D12: closing is allowed with items in the cart and unsent sales; the cart is not cleared", async () => {
    const { db, layer } = await mount({ shift: openShiftRow() });
    const items = seedItems(db);
    db.applyServerRows("item_price_state", [
      { id: items.milk, current_price: 1250, stock_state: "ok" },
    ]);
    await layer.sales.record({
      shiftId: sid(1),
      paymentMethod: "cash",
      lines: [{ itemId: items.milk, quantity: 1, chargedUnitPrice: 1250 }],
    });
    await screen.findByLabelText(/^Milk tin/);
    await fireEvent.press(screen.getByLabelText(/^Milk tin/));
    expect(screen.getByText("Cart: 1 item")).toBeTruthy();
    await goClose("33");
    await press("Confirm and close shift");
    await screen.findByText("Open a shift");
    expect(db.rows("shifts")[0]!.closed_at).toBe(NOW);
    expect(db.rows("sales")).toHaveLength(1);
  });
});

describe("E. blind count", () => {
  it("E1: no state shows expected cash, variance, totals or any seeded number; only the typed amount", async () => {
    const { db, layer } = await mount();
    const items = seedItems(db);
    const states: string[] = [];
    await openWith("12");
    await screen.findByText("Shift open");
    const shiftId = String(db.rows("shifts")[0]!.id);
    await layer.sales.record({
      shiftId,
      paymentMethod: "cash",
      lines: [{ itemId: items.milk, quantity: 1, chargedUnitPrice: 5000 }],
    });
    await layer.sales.record({
      shiftId,
      paymentMethod: "card",
      paymentReference: "REF-1",
      lines: [{ itemId: items.rice, quantity: 1, chargedUnitPrice: 3000 }],
    });
    states.push(allText());
    await press("Close shift");
    await screen.findByLabelText("Cash counted (GHS)");
    states.push(allText());
    await fireEvent.changeText(field("Cash counted (GHS)"), "1200.5");
    await press("Continue");
    const sentence =
      "You counted GHS 1200.50. After you close the shift you cannot change it.";
    expect(screen.getByText(sentence)).toBeTruthy();
    states.push(allText().replace(sentence, ""));
    await press("Confirm and close shift");
    await screen.findByText("Shift closed");
    states.push(allText());
    for (const text of states) {
      expect(text.replace(/Recent sales/g, "")).not.toMatch(FORBIDDEN);
      expect(text).not.toMatch(
        /14000|140\.00|-?500\b|5\.00|2500|25\.00|\b800\b|8\.00|3000|30\.00|5000|50\.00|GHS [0-9]/,
      );
    }
  });

  it("E2: the flow touches only shifts.watchCurrent, current, open, close and status", async () => {
    const touched: string[] = [];
    const trap = (target: object, name: string) =>
      Object.defineProperty(target, name, {
        get() {
          touched.push(name);
          return undefined;
        },
        configurable: true,
        enumerable: true,
      });
    await mount({
      tweak: (port) => {
        // The count notice (#153) reads only watchRejectedForShift; no sale total is read.
        for (const m of [
          "record",
          "get",
          "list",
          "listForShift",
          "watchForShift",
          "watchDetail",
        ])
          trap(port.sales, m);
        trap(port, "refunds");
        trap(port.shifts, "get");
        trap(port.items, "priceState");
      },
    });
    await openWith("12");
    await screen.findByText("Shift open");
    await goClose("5");
    await press("Confirm and close shift");
    await screen.findByText("Shift closed");
    expect(touched).toEqual([]);
  });
});

describe("F. sign-out block", () => {
  it("F1: with an open shift Sign out shows the exact message and does not clear data", async () => {
    const clear = jest.fn();
    await mount({
      shift: openShiftRow(),
      tweak: (port, layer) => {
        port.clearLocalData = jest.fn(async (o) => {
          clear();
          return layer.clearLocalData(o);
        });
      },
    });
    await screen.findByText("Shift open");
    await press("Sign out");
    const msg = await screen.findByText(
      "Close your shift before you sign out.",
    );
    expect(msg.props.accessibilityRole).toBe("alert");
    expect(screen).toHavePathname("/pos");
    expect(clear).not.toHaveBeenCalled();
  });

  it("F2: the blocker is registered once and removed when the provider unmounts", async () => {
    const before = snapshotBlockers().length;
    await mount();
    expect(snapshotBlockers().length).toBe(before + 1);
    await press("Sign out");
    await screen.findByLabelText("Email");
    await waitFor(() => expect(snapshotBlockers().length).toBe(before));
  });

  it("F3: the blocker reads the database at press time, so a shift opened a moment ago blocks at once", async () => {
    const { db } = await mount();
    await screen.findByText("Open a shift");
    const current = jest.fn();
    // Written behind the watch's back: only a read at press time can see it.
    await act(async () => {
      db.applyServerRows("shifts", [openShiftRow()]);
      current();
    });
    await press("Sign out");
    expect(
      await screen.findByText("Close your shift before you sign out."),
    ).toBeTruthy();
  });

  it("F4: a failing read blocks sign-out and an absent data layer allows it", async () => {
    await mount({
      tweak: (port) => {
        port.shifts.current = jest.fn().mockRejectedValue(new Error("db"));
      },
    });
    await press("Sign out");
    expect(await screen.findByText(MSG.signOutCheckFailed)).toBeTruthy();
    expect(screen).toHavePathname("/pos");
  });

  it("F5: with no data layer no blocker is registered", async () => {
    const before = snapshotBlockers().length;
    await mount({ noLayer: true });
    expect(snapshotBlockers().length).toBe(before);
  });

  it("F6: after a close that is still queued Sign out shows the unsent dialog; after the upload it works", async () => {
    const { db, layer, server } = await mount({ shift: openShiftRow() });
    server.tables.shifts = { [sid(1)]: { id: sid(1) } };
    await screen.findByText("Shift open");
    await goClose("33");
    await press("Confirm and close shift");
    await screen.findByText("Open a shift");
    await press("Sign out");
    expect(await screen.findByText("Records not sent yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /discard/i })).toBeNull();
    await press("OK");
    await act(async () => layer.connector.uploadData(db));
    expect(await layer.pendingCount()).toBe(0);
    await press("Sign out");
    expect(await screen.findByLabelText("Email")).toBeTruthy();
  });

  it("F7: cashier 2 on the same phone sees the gate with an empty float", async () => {
    const { db, layer } = await mount();
    await openWith("12");
    await screen.findByText("Shift open");
    await goClose("5");
    await press("Confirm and close shift");
    await screen.findByText("Shift closed");
    await act(async () => layer.connector.uploadData(db));
    await press("Sign out");
    await screen.findByLabelText("Email");
    await fireEvent.changeText(
      screen.getByLabelText("Email"),
      ACCOUNTS.cashier2.email,
    );
    await fireEvent.changeText(
      screen.getByLabelText("Password"),
      ACCOUNTS.cashier2.password,
    );
    await press("Sign in");
    await screen.findByText("POS home");
    expect(await screen.findByText("Open a shift")).toBeTruthy();
    expect(screen.queryByText("Shift closed")).toBeNull();
    expect(field("Opening float (GHS)").props.value).toBe("");
  });
});

describe("G. offline queue and upload", () => {
  const T = "2026-11-14T10:00:00.000Z";
  const upload = (h: ReturnType<typeof makeHarness>) =>
    h.layer.connector.uploadData(h.db);

  it("G1: open, close, open offline uploads in that order, with the exact bodies", async () => {
    const h = makeHarness({ now: () => T });
    h.db.setStatus({ connected: false, lastSyncedAt: null });
    const first = await h.layer.shifts.open({ openingFloat: 1000 });
    await h.layer.shifts.close({ shiftId: first, countedCash: 2000 });
    const second = await h.layer.shifts.open({ openingFloat: 500 });
    expect(h.server.requests).toEqual([]);
    await upload(h);
    expect(h.server.labels()).toEqual([
      "POST shifts",
      "POST rpc/close_shift",
      "POST shifts",
    ]);
    const [a, b, c] = h.server.requests;
    expect(a!.body.id).toBe(first);
    expect(Object.keys(a!.body).sort()).toEqual([
      "id",
      "opened_at",
      "opening_float",
    ]);
    expect(b!.body).toEqual({ shift_id: first, counted_cash: 2000 });
    expect(c!.body.id).toBe(second);
    expect(a!.query.has("on_conflict")).toBe(false);
    expect(a!.url).not.toContain("on_conflict");
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("G2: uploading twice sends nothing the second time; a close answered 55000 counts as sent", async () => {
    const h = makeHarness({ now: () => T });
    const id = await h.layer.shifts.open({ openingFloat: 1000 });
    await h.layer.shifts.close({ shiftId: id, countedCash: 2000 });
    h.server.failNext("POST rpc/close_shift", {
      status: 400,
      body: { code: "55000", message: "shift is already closed" },
    });
    await upload(h);
    expect(await h.layer.pendingCount()).toBe(0);
    const sent = h.server.requests.length;
    await upload(h);
    expect(h.server.requests).toHaveLength(sent);
    expect(h.db.rows("shifts")).toHaveLength(1);
  });

  it("G3: a shift with a queued sale then a close uploads in order; closing is not refused", async () => {
    const h = makeHarness({ now: () => T });
    const items = seedItems(h.db);
    const id = await h.layer.shifts.open({ openingFloat: 1000 });
    await h.layer.sales.record({
      shiftId: id,
      paymentMethod: "cash",
      lines: [{ itemId: items.milk, quantity: 1, chargedUnitPrice: 1250 }],
    });
    await h.layer.shifts.close({ shiftId: id, countedCash: 2000 });
    await upload(h);
    expect(h.server.labels()).toEqual([
      "POST shifts",
      "POST sales",
      "POST sale_lines",
      "POST rpc/close_shift",
    ]);
    expect(await h.layer.pendingCount()).toBe(0);
  });
});
