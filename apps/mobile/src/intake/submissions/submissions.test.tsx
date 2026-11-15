process.env.TZ = "UTC";

import { randomUUID } from "node:crypto";
import { router } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
  within,
} from "expo-router/testing-library";
import { Alert, BackHandler, StyleSheet } from "react-native";
import { ACCOUNTS, makeEnv, seedStore } from "../../auth/testing/harness";
import { AuthError, type DataLayerPort } from "../../auth/types";
import { MIN_TOUCH } from "../../auth/ui";
import { ValidationError } from "../../db";
import type { DataLayer } from "../../db/data-layer";
import { makeHarness } from "../../db/testing/harness";
import {
  idN,
  isStorage,
  storageError,
  untilStatus,
} from "../../db/testing/photo-helpers";
import { setAuthServiceForTests } from "../../runtime";

/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock(
  "expo-camera",
  () =>
    require("../../components/LiveCamera/testing/camera-mock").expoCameraMock,
);
jest.mock(
  "expo-location",
  () =>
    require("../../components/LiveCamera/testing/location-mock")
      .expoLocationMock,
);
jest.mock(
  "expo-file-system",
  () =>
    require("../../components/LiveCamera/testing/files-mock")
      .expoFileSystemMock,
);
jest.mock(
  "expo-image-manipulator",
  () =>
    require("../../components/LiveCamera/testing/manipulator-mock")
      .expoManipulatorMock,
);
/* eslint-enable @typescript-eslint/no-require-imports */

const BUYER = ACCOUNTS.buyer.id;
const BUYER2 = ACCOUNTS.buyer2.id;
const T1005 = "2026-11-14T10:05:00.000Z";
const RLS = storageError("403", "new row violates row-level security policy");

const TOMATO = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Tomato Paste 400g",
  barcode: "6001234567899",
  unit: "400g tin",
  active: 1,
};
const RICE = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Rice 5kg",
  barcode: null,
  unit: "5kg bag",
  active: 1,
};
const SECRET_ITEM = {
  id: "10000000-0000-4000-8000-000000000009",
  name: "Zucchini Secret",
  barcode: null,
  unit: "kg",
  active: 1,
};

type H = ReturnType<typeof makeHarness>;

// The router test renderer fakes timers; the queue helpers need setImmediate and friends.
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
});
afterEach(() => {
  setAuthServiceForTests(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ---- seeding ---------------------------------------------------------------

function sub(over: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    mode: "melchior",
    item_id: TOMATO.id,
    quantity: 3,
    unit_cost: 56000,
    total_paid: 168000,
    photo_path: null,
    buyer_id: BUYER,
    captured_at: T1005,
    gps_latitude: null,
    gps_longitude: null,
    status: "pending",
    rejection_reason: null,
    created_at: T1005,
    ...over,
  };
}
const seed = (h: H, ...rows: Record<string, unknown>[]) =>
  h.db.applyServerRows("purchase_submissions", rows);

function failedRow(over: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    table_name: "purchase_submissions",
    record_id: randomUUID(),
    op: "PUT",
    payload: JSON.stringify({
      item_id: TOMATO.id,
      quantity: 2,
      mode: "melchior",
      captured_at: "2026-11-14T08:00:00.000Z",
      unit_cost: 100,
    }),
    error_code: null,
    error_message: null,
    http_status: null,
    reason: "rejected",
    failed_at: "2026-11-14T11:00:00.000Z",
    ...over,
  };
}
/** A refused submission as it is on the phone: its local row and its failed row. */
function seedFailed(h: H, reason: string, over: Record<string, unknown> = {}) {
  const s = sub({ id: randomUUID(), ...over });
  seed(h, s);
  const f = failedRow({ record_id: s.id, reason, ...over });
  h.db.applyServerRows("failed_uploads", [f]);
  return { s, f };
}

/** A real Makola submission whose photo failed with 403, moved aside by the connector. */
async function makeFailedPhoto(h: H, n = 1) {
  const uri = h.files.add(`file:///docs/purchase-photos/${n}.jpg`);
  h.server.failNext(isStorage, RLS);
  const id = await h.layer.submissions.recordMakola({
    itemId: TOMATO.id,
    quantity: 3,
    totalPaid: 1000,
    photo: { path: uri, capturedAt: "2026-11-14T09:00:00.000Z", gps: null },
  });
  await h.layer.connect();
  await untilStatus(h.db, id, "failed");
  await h.layer.connector.uploadData(h.db);
  const failed = (await h.layer.failedUploads.list()).find(
    (f) => f.recordId === id,
  )!;
  return { id, uri, failedId: failed.id };
}

/** A Melchior new item both buyers made offline: the item refused, the submission skipped. */
async function makeNewItemPair(h: H, name = "Sardines") {
  await h.layer.submissions.record({
    mode: "melchior",
    newItem: { name, barcode: "5901234123457", unit: "125g tin" },
    quantity: 24,
    unitCost: 3200,
  });
  h.server.failNext("POST items", {
    status: 409,
    body: {
      code: "23505",
      message: "duplicate key value violates unique constraint",
    },
  });
  await h.layer.connector.uploadData(h.db);
}

// ---- mounting --------------------------------------------------------------

interface MountOpts {
  url?: string;
  account?: typeof ACCOUNTS.buyer;
  harness?: H;
  setup?: (h: H) => void | Promise<void>;
  wrap?: (layer: DataLayer) => DataLayerPort;
  offline?: boolean;
  noLayer?: boolean;
}

async function mount(opts: MountOpts = {}) {
  const account = opts.account ?? ACCOUNTS.buyer;
  const h = opts.harness ?? makeHarness({ userId: account.id });
  h.db.applyServerRows("items", [TOMATO, RICE, SECRET_ITEM]);
  await opts.setup?.(h);
  const env = makeEnv({ dataLayer: opts.wrap ? opts.wrap(h.layer) : h.layer });
  seedStore(env.store, account);
  if (opts.offline) env.client.failAll = new AuthError("offline");
  if (opts.noLayer)
    jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
  setAuthServiceForTests(env.service);
  const view = await renderRouter("./app", {
    initialUrl: opts.url ?? "/intake/submissions",
  });
  return { h, env, view };
}

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const textOf = (n: { props: { children?: unknown } }) =>
  [n.props.children].flat(5).join("");
const texts = (el: Parameters<typeof within>[0]) =>
  within(el)
    .queryAllByText(/./)
    .map((n) => textOf(n));
const card = (id: string) => screen.getByTestId(`submission-${id}`);
const cardTexts = (id: string) => texts(card(id));
const cardIds = () =>
  screen
    .queryAllByTestId(/^submission-/)
    .map((n) => String(n.props.testID).slice("submission-".length));
const failedIds = () =>
  screen
    .queryAllByTestId(/^failed-[0-9a-f]/)
    .map((n) => String(n.props.testID).slice("failed-".length));
const screenText = () =>
  screen
    .queryAllByText(/./)
    .map((n) => textOf(n))
    .join("\n");
/** Waits for something on the screen (the DB-only waits use `until`). */
const until = (cond: () => boolean) =>
  waitFor(
    () => {
      if (!cond()) throw new Error("not yet");
    },
    { timeout: 4000 },
  );
const settle = () => act(async () => {});
const flat = (el: { props: { style?: unknown } }) =>
  StyleSheet.flatten(el.props.style as never) as Record<string, unknown>;

// ---- A. opening and layout ----------------------------------------------------

describe("A. opening and layout", () => {
  it("A1: a Buyer sees the heading and Back, not the placeholder", async () => {
    await mount();
    expect(
      await screen.findByRole("header", { name: "My submissions" }),
    ).toBeTruthy();
    await screen.findByText("No submissions yet.");
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByText("This screen is not built yet.")).toBeNull();
  });

  /** The Android back button: the handlers the screen registered, newest first. */
  const hardwareBack = () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation(((
      _event: string,
      handler: () => boolean | null | undefined,
    ) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    }) as never);
    return () => act(async () => void handlers.at(-1)?.());
  };

  it("A2: the home button opens it; Back and the hardware back return to /intake", async () => {
    const pressHardware = hardwareBack();
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("My submissions");
    await screen.findByText("No submissions yet.");
    expect(screen).toHavePathname("/intake/submissions");
    await press("Back");
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");

    await press("My submissions");
    await screen.findByText("No submissions yet.");
    await pressHardware();
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");
  });

  it("A2: opened cold (deep link), Back lands on /intake", async () => {
    await mount();
    await screen.findByText("No submissions yet.");
    expect(router.canGoBack()).toBe(false);
    await press("Back");
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");
  });

  it("A2: opened cold, the hardware back lands on /intake", async () => {
    const pressHardware = hardwareBack();
    await mount();
    await screen.findByText("No submissions yet.");
    await pressHardware();
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");
  });

  it("A3: the role redirects of this route are covered by intake.test.tsx and routes.test.tsx (C cases); a Cashier is sent to /pos", async () => {
    await mount({ account: ACCOUNTS.cashier });
    await settle();
    await settle();
    expect(screen).toHavePathname("/pos");
    expect(screen.queryByText("No submissions yet.")).toBeNull();
  });

  it("A4: Loading while the sources have not answered, then the list", async () => {
    let answer: ((rows: never[]) => void) | null = null;
    await mount({
      wrap: (layer) => ({
        ...layer,
        photoUploads: {
          watch: (cb) => {
            answer = cb as (rows: never[]) => void;
            return () => undefined;
          },
        },
      }),
    });
    expect(await screen.findByText("Loading submissions...")).toBeTruthy();
    expect(screen.queryByTestId("submissions-list")).toBeNull();
    expect(screen.queryByText("No submissions yet.")).toBeNull();
    await act(async () => answer?.([]));
    expect(await screen.findByText("No submissions yet.")).toBeTruthy();
  });

  it("A4: a source that throws gives the error text and Back; so does a null layer", async () => {
    await mount({
      wrap: (layer) => ({
        ...layer,
        failedUploads: {
          ...layer.failedUploads,
          watch: () => {
            throw new Error("no table");
          },
        },
      }),
    });
    expect(
      await screen.findByText("Could not load your submissions."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByTestId("submissions-list")).toBeNull();
  });

  it("A4: no data layer gives the same text", async () => {
    await mount({ noLayer: true });
    expect(
      await screen.findByText("Could not load your submissions."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("A5: empty state", async () => {
    await mount();
    expect(await screen.findByText("No submissions yet.")).toBeTruthy();
    expect(
      screen.getByText("Purchases you save will appear here."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByText("Failed uploads")).toBeNull();
  });
});

// ---- B. the list -----------------------------------------------------------------

describe("B. the list: content, order, status labels", () => {
  it("B1: a waiting Melchior row reads in order and has no approval line", async () => {
    const id = randomUUID();
    await mount({
      setup: async (h) => {
        await h.layer.submissions.record({
          id,
          mode: "melchior",
          itemId: TOMATO.id,
          quantity: 3,
          unitCost: 56000,
          capturedAt: T1005,
        });
      },
    });
    await screen.findByTestId(`submission-${id}`);
    expect(cardTexts(id)).toEqual([
      "Tomato Paste 400g",
      "Quantity: 3",
      "Date: 14 Nov 2026, 10:05",
      "Source: Melchior",
      "Waiting to upload",
    ]);
  });

  it("B2: pending, approved and rejected rows show Uploaded and the decision", async () => {
    const [p, a, r] = [randomUUID(), randomUUID(), randomUUID()];
    await mount({
      setup: (h) =>
        seed(
          h,
          sub({ id: p, status: "pending" }),
          sub({ id: a, status: "approved" }),
          sub({
            id: r,
            status: "rejected",
            rejection_reason: "Price too high",
          }),
        ),
    });
    await screen.findByTestId(`submission-${p}`);
    expect(cardTexts(p).slice(-2)).toEqual(["Uploaded", "Pending approval"]);
    expect(cardTexts(a).slice(-2)).toEqual(["Uploaded", "Approved"]);
    expect(cardTexts(r).slice(-3)).toEqual([
      "Uploaded",
      "Rejected",
      "Reason: Price too high",
    ]);
  });

  it("B3: an approved card shows no money, price, batch or stock", async () => {
    const a = randomUUID();
    await mount({
      setup: (h) =>
        seed(
          h,
          sub({
            id: a,
            status: "approved",
            unit_cost: 56000,
            total_paid: 168000,
          }),
        ),
    });
    await screen.findByTestId(`submission-${a}`);
    const all = screenText();
    expect(all).not.toMatch(/GHS|price|batch|stock|cost/i);
    for (const bad of ["56000", "168000", "560.00", "1,680.00"])
      expect(all).not.toContain(bad);
  });

  it("B4: newest captured_at first, equal ones by id ascending", async () => {
    const ids = [1, 2, 3, 4, 5, 6].map(idN);
    await mount({
      setup: async (h) => {
        seed(
          h,
          sub({
            id: ids[0],
            captured_at: "2026-11-10T10:00:00.000Z",
            status: "approved",
          }),
          sub({
            id: ids[1],
            captured_at: "2026-11-12T10:00:00.000Z",
            status: "rejected",
            rejection_reason: "x",
          }),
          sub({ id: ids[2], captured_at: "2026-11-13T10:00:00.000Z" }),
          sub({ id: ids[4], captured_at: "2026-11-11T10:00:00.000Z" }),
          sub({ id: ids[3], captured_at: "2026-11-11T10:00:00.000Z" }),
        );
        await h.layer.submissions.record({
          id: ids[5],
          mode: "melchior",
          itemId: TOMATO.id,
          quantity: 1,
          unitCost: 1,
          capturedAt: "2026-11-14T10:00:00.000Z",
        });
      },
    });
    await screen.findByTestId(`submission-${ids[0]}`);
    // 6 newest, 3 (13th), 2 (12th), then ids 4 and 5 (11th, id ascending), then 1 (10th)
    expect(cardIds()).toEqual([ids[5], ids[2], ids[1], ids[3], ids[4], ids[0]]);
  });

  it("B5: order is captured_at, not created_at", async () => {
    const [older, newer] = [idN(1), idN(2)];
    await mount({
      setup: (h) =>
        seed(
          h,
          sub({
            id: older,
            captured_at: "2026-11-01T10:00:00.000Z",
            created_at: "2026-11-14T12:00:00.000Z",
          }),
          sub({
            id: newer,
            captured_at: "2026-11-05T10:00:00.000Z",
            created_at: "2026-11-05T10:00:00.000Z",
          }),
        ),
    });
    await screen.findByTestId(`submission-${older}`);
    expect(cardIds()).toEqual([newer, older]);
  });

  it("B6: quantity formats", async () => {
    const ids = [1, 2, 3].map(idN);
    await mount({
      setup: (h) =>
        seed(
          h,
          sub({ id: ids[0], quantity: 1 }),
          sub({ id: ids[1], quantity: 1234 }),
          sub({ id: ids[2], quantity: 9007199254740991 }),
        ),
    });
    await screen.findByTestId(`submission-${ids[0]}`);
    expect(cardTexts(ids[0]!)).toContain("Quantity: 1");
    expect(cardTexts(ids[1]!)).toContain("Quantity: 1,234");
    expect(cardTexts(ids[2]!)).toContain("Quantity: 9,007,199,254,740,991");
  });

  it("B7: date formats", async () => {
    const ids = [1, 2, 3, 4].map(idN);
    await mount({
      setup: (h) =>
        seed(
          h,
          sub({ id: ids[0], captured_at: "2026-11-14T10:05:00.000Z" }),
          sub({ id: ids[1], captured_at: "2026-11-14 10:05:00+00" }),
          sub({ id: ids[2], captured_at: "2026-01-02T00:07:00.000Z" }),
          sub({ id: ids[3], captured_at: "not a date" }),
        ),
    });
    await screen.findByTestId(`submission-${ids[0]}`);
    expect(cardTexts(ids[0]!)).toContain("Date: 14 Nov 2026, 10:05");
    expect(cardTexts(ids[1]!)).toContain("Date: 14 Nov 2026, 10:05");
    expect(cardTexts(ids[2]!)).toContain("Date: 2 Jan 2026, 00:07");
    expect(cardTexts(ids[3]!)).toContain("Date unknown");
  });

  it("B8: a Makola row waiting for its photo, then the photo uploaded", async () => {
    let id = "";
    const melchiorId = randomUUID();
    const { h } = await mount({
      setup: async (hh) => {
        // The runner may not reach Storage: the photo stays pending.
        hh.server.failNext(isStorage, "throw", 50);
        const uri = hh.files.add("file:///docs/purchase-photos/b8.jpg");
        id = await hh.layer.submissions.recordMakola({
          itemId: TOMATO.id,
          quantity: 3,
          totalPaid: 1000,
          photo: { path: uri, capturedAt: T1005, gps: null },
        });
        await hh.layer.submissions.record({
          id: melchiorId,
          mode: "melchior",
          itemId: TOMATO.id,
          quantity: 1,
          unitCost: 5,
          capturedAt: "2026-11-14T09:00:00.000Z",
        });
      },
    });
    await screen.findByTestId(`submission-${id}`);
    expect(cardTexts(id)).toEqual([
      "Tomato Paste 400g",
      "Quantity: 3",
      "Date: 14 Nov 2026, 10:05",
      "Source: Makola",
      "Waiting to upload",
      "Photo waiting to upload",
    ]);
    expect(cardTexts(melchiorId)).not.toContain("Photo waiting to upload");
    await act(async () => {
      await h.db.execute(
        "UPDATE photo_uploads SET status = 'uploaded' WHERE id = ?",
        [id],
      );
    });
    await until(() => !cardTexts(id).includes("Photo waiting to upload"));
    expect(cardTexts(id)).toContain("Waiting to upload");
  });

  it("B9: a new item saved offline is one card with the new name", async () => {
    await mount({
      setup: async (h) => {
        await h.layer.submissions.record({
          mode: "melchior",
          newItem: { name: "Sardines", barcode: "999", unit: "125g tin" },
          quantity: 24,
          unitCost: 3200,
        });
      },
    });
    await screen.findByText("Sardines");
    expect(cardIds()).toHaveLength(1);
    expect(screen.getAllByTestId(/^submission-/)).toHaveLength(1);
    expect(texts(screen.getAllByTestId(/^submission-/)[0]!)).toContain(
      "Waiting to upload",
    );
    expect(failedIds()).toEqual([]);
  });

  it("B10: an item that is not on the phone shows Unknown item", async () => {
    const id = randomUUID();
    await mount({ setup: (h) => seed(h, sub({ id, item_id: randomUUID() })) });
    await screen.findByTestId(`submission-${id}`);
    expect(cardTexts(id)[0]).toBe("Unknown item");
  });

  it("B11: an unknown status shows Status unknown and does not crash", async () => {
    const id = randomUUID();
    await mount({ setup: (h) => seed(h, sub({ id, status: "cancelled" })) });
    await screen.findByTestId(`submission-${id}`);
    expect(cardTexts(id).slice(-2)).toEqual(["Uploaded", "Status unknown"]);
  });
});

// ---- C. rejection reason ------------------------------------------------------------

describe("C. rejection reason", () => {
  const rejected = (reason: string | null) => {
    const id = randomUUID();
    return {
      id,
      open: () =>
        mount({
          setup: (h) =>
            seed(h, sub({ id, status: "rejected", rejection_reason: reason })),
        }),
    };
  };

  it("C1: a short reason is shown in full, with no button", async () => {
    const reason = "x".repeat(40);
    const r = rejected(reason);
    await r.open();
    await screen.findByText(`Reason: ${reason}`);
    expect(screen.queryByText("Show full reason")).toBeNull();
  });

  it("C2: 201 characters are cut at 200 with a toggle; exactly 200 is whole", async () => {
    const digits = (n: number) =>
      Array.from({ length: n }, (_, i) => String(i % 10)).join("");
    const long = digits(201);
    const r = rejected(long);
    await r.open();
    await screen.findByText(`Reason: ${long.slice(0, 200)}...`);
    expect(screen.queryByText(`Reason: ${long}`)).toBeNull();
    await press("Show full reason");
    expect(screen.getByText(`Reason: ${long}`)).toBeTruthy();
    await press("Show less");
    expect(screen.getByText(`Reason: ${long.slice(0, 200)}...`)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Show full reason" }),
    ).toBeTruthy();
  });

  it("C2: exactly 200 characters shows in full without the button", async () => {
    const exact = "y".repeat(200);
    await rejected(exact).open();
    await screen.findByText(`Reason: ${exact}`);
    expect(screen.queryByText("Show full reason")).toBeNull();
  });

  it("C3: leading and trailing spaces go, the inner line break stays", async () => {
    await rejected("  first line\nsecond line  \n").open();
    expect(
      await screen.findByText("Reason: first line\nsecond line"),
    ).toBeTruthy();
  });

  it.each([null, "", "   \n "])(
    "C4: a reason of %j shows No reason given.",
    async (reason) => {
      await rejected(reason).open();
      expect(await screen.findByText("Reason: No reason given.")).toBeTruthy();
    },
  );
});

// ---- D. own rows only -------------------------------------------------------------------

describe("D. own rows only", () => {
  const seedBoth = (h: H) => {
    seed(
      h,
      sub({ id: idN(1), quantity: 11 }),
      sub({
        id: idN(2),
        buyer_id: BUYER2,
        item_id: SECRET_ITEM.id,
        quantity: 777,
        status: "pending",
      }),
      sub({
        id: idN(3),
        buyer_id: BUYER2,
        item_id: SECRET_ITEM.id,
        quantity: 778,
        status: "approved",
      }),
      sub({
        id: idN(4),
        buyer_id: BUYER2,
        item_id: SECRET_ITEM.id,
        quantity: 779,
        status: "rejected",
        rejection_reason: "B secret reason",
      }),
    );
  };

  it("D1: only the signed-in buyer's rows show", async () => {
    await mount({
      setup: async (h) => {
        seedBoth(h);
        // a waiting row of B on the same phone
        await h.db.writeTransaction(async (tx) => {
          await tx.execute(
            `INSERT INTO purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at, status, created_at)
             VALUES (?, 'melchior', ?, 780, 1, ?, ?, 'pending', ?)`,
            [idN(5), SECRET_ITEM.id, BUYER2, T1005, T1005],
          );
        });
      },
    });
    await screen.findByTestId(`submission-${idN(1)}`);
    expect(cardIds()).toEqual([idN(1)]);
    const all = screenText();
    for (const bad of ["Zucchini", "777", "778", "779", "780", "B secret"])
      expect(all).not.toContain(bad);
  });

  it("D2: after clearLocalData and the sign-in of buyer B, A's rows are not shown", async () => {
    const first = makeHarness({ userId: BUYER });
    first.db.applyServerRows("items", [TOMATO]);
    seed(first, sub({ id: idN(1), quantity: 4242 }));
    await first.layer.clearLocalData({ discardPending: true });
    const second = makeHarness({ userId: BUYER2, db: first.db });
    await mount({ account: ACCOUNTS.buyer2, harness: second });
    await screen.findByText("No submissions yet.");
    expect(screenText()).not.toContain("4242");
  });
});

// ---- E. live updates and offline ----------------------------------------------------------

describe("E. live updates and offline", () => {
  it("E1: a synced row changes from pending to approved and to rejected live", async () => {
    const id = randomUUID();
    const { h } = await mount({ setup: (hh) => seed(hh, sub({ id })) });
    await screen.findByText("Pending approval");
    await act(async () => seed(h, sub({ id, status: "approved" })));
    await screen.findByText("Approved");
    expect(screen.queryByText("Pending approval")).toBeNull();
    await act(async () =>
      seed(h, sub({ id, status: "rejected", rejection_reason: "Wrong tin" })),
    );
    await screen.findByText("Reason: Wrong tin");
    expect(screen.queryByText("Approved")).toBeNull();
  });

  it("E2: a saved purchase appears on top as waiting, then Uploaded after the connector", async () => {
    const old = randomUUID();
    const { h } = await mount({
      setup: (hh) =>
        seed(hh, sub({ id: old, captured_at: "2026-11-01T10:00:00.000Z" })),
    });
    await screen.findByTestId(`submission-${old}`);
    let id = "";
    await act(async () => {
      id = await h.layer.submissions.record({
        mode: "melchior",
        itemId: RICE.id,
        quantity: 2,
        unitCost: 100,
        capturedAt: "2026-11-14T10:00:00.000Z",
      });
    });
    await screen.findByTestId(`submission-${id}`);
    expect(cardIds()[0]).toBe(id);
    expect(cardTexts(id).slice(-1)).toEqual(["Waiting to upload"]);
    await act(async () => {
      await h.layer.connector.uploadData(h.db);
    });
    await until(() => cardTexts(id).includes("Uploaded"));
    expect(cardTexts(id).slice(-2)).toEqual(["Uploaded", "Pending approval"]);
  });

  it("E3: a row removed by a sync checkpoint disappears", async () => {
    const [keep, gone] = [idN(1), idN(2)];
    const { h } = await mount({
      setup: (hh) =>
        seed(
          hh,
          sub({ id: keep }),
          sub({ id: gone, captured_at: "2026-11-01T10:00:00.000Z" }),
        ),
    });
    await screen.findByTestId(`submission-${gone}`);
    await act(async () => {
      await h.db.execute("DELETE FROM purchase_submissions WHERE id = ?", [
        gone,
      ]);
    });
    await until(() => !cardIds().includes(gone));
    expect(cardIds()).toEqual([keep]);
  });

  it("E4: offline, a mixed list renders from local data and no request is made", async () => {
    const ids = [1, 2, 3, 4].map(idN);
    const { h } = await mount({
      offline: true,
      setup: async (hh) => {
        seed(
          hh,
          sub({ id: ids[0], status: "approved" }),
          sub({ id: ids[1], status: "rejected", rejection_reason: "No" }),
        );
        await hh.layer.submissions.record({
          id: ids[2],
          mode: "melchior",
          itemId: TOMATO.id,
          quantity: 1,
          unitCost: 1,
          capturedAt: "2026-11-14T12:00:00.000Z",
        });
        seedFailed(hh, "rejected", { id: ids[3] });
      },
    });
    await screen.findByTestId(`submission-${ids[0]}`);
    expect(cardTexts(ids[2]!).slice(-1)).toEqual(["Waiting to upload"]);
    expect(cardTexts(ids[0]!)).toContain("Approved");
    expect(cardTexts(ids[1]!)).toContain("Reason: No");
    expect(screen.getByText("Failed uploads")).toBeTruthy();
    expect(h.db.status().connected).toBe(false);
    expect(h.server.requests).toHaveLength(0);
  });

  it("E5: unmounting unsubscribes from all three and a late value does nothing", async () => {
    const unsub = [jest.fn(), jest.fn(), jest.fn()];
    const cbs: ((rows: never[]) => void)[] = [];
    const error = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const { view } = await mount({
      wrap: (layer) => ({
        ...layer,
        submissions: {
          ...layer.submissions,
          watchMine: (cb) => {
            cbs.push(cb as never);
            return unsub[0]!;
          },
        },
        failedUploads: {
          ...layer.failedUploads,
          watch: (cb) => {
            cbs.push(cb as never);
            return unsub[1]!;
          },
        },
        photoUploads: {
          watch: (cb) => {
            cbs.push(cb as never);
            return unsub[2]!;
          },
        },
      }),
    });
    expect(await screen.findByText("Loading submissions...")).toBeTruthy();
    // One more failedUploads watch: the sync header (#35).
    expect(cbs).toHaveLength(4);
    await view.unmount();
    expect(unsub.map((u) => u.mock.calls.length)).toEqual([1, 2, 1]);
    error.mockClear();
    warn.mockClear();
    for (const cb of cbs) await act(async () => cb([]));
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

// ---- F. failed uploads ------------------------------------------------------------------------

describe("F. failed uploads", () => {
  it("F1: failed entries sit above the submissions, newest failed_at first; no heading without them", async () => {
    const sid = idN(100);
    const f = [1, 2, 3].map((n) =>
      failedRow({
        id: idN(n),
        record_id: idN(50 + n),
        failed_at: `2026-11-1${n}T10:00:00.000Z`,
      }),
    );
    await mount({
      setup: (h) => {
        seed(h, sub({ id: sid }));
        h.db.applyServerRows("failed_uploads", [f[1]!, f[0]!, f[2]!]);
      },
    });
    await screen.findByText("Failed uploads");
    expect(failedIds()).toEqual([idN(3), idN(2), idN(1)]);
    const list = screen.getByTestId("submissions-list");
    const order = within(list)
      .queryAllByTestId(/^(failed|submission)-[0-9a-f]/)
      .map((n) => String(n.props.testID));
    expect(order.at(-1)).toBe(`submission-${sid}`);
    expect(order).toHaveLength(4);
  });

  it("F2: a failed Makola photo shows its details, Retry and Dismiss, and is not listed twice", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    await mount({ setup: async (h) => void (made = await makeFailedPhoto(h)) });
    await screen.findByTestId(`failed-${made.failedId}`);
    expect(texts(screen.getByTestId(`failed-${made.failedId}`))).toEqual([
      "Tomato Paste 400g",
      "Quantity: 3",
      "Date: 14 Nov 2026, 09:00",
      "Source: Makola",
      "Upload failed",
      "The photo could not be uploaded.",
      "Error code: 403",
      "Retry",
      "Dismiss",
    ]);
    expect(screen.queryByTestId(`submission-${made.id}`)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry upload of Tomato Paste 400g" }),
    ).toBeTruthy();
  });

  it("F3: a refused new item pair is two failed entries with Dismiss only, matching the home count", async () => {
    await mount({
      url: "/intake",
      setup: (h) => makeNewItemPair(h),
    });
    await screen.findByText("2 failed to upload. See My submissions.");
    await fireEvent.press(
      screen.getByRole("link", { name: /^\d+ failed to upload\. See/ }),
    );
    await screen.findByText("Failed uploads");
    expect(failedIds()).toHaveLength(2);
    const all = failedIds().map((id) =>
      texts(screen.getByTestId(`failed-${id}`)),
    );
    const item = all.find((t) => t[0] === "New item: Sardines")!;
    const skipped = all.find((t) => t[0] === "Sardines")!;
    expect(item).toEqual([
      "New item: Sardines",
      "Upload failed",
      "The server refused this record. Enter the purchase again.",
      "Error code: 23505",
      "Dismiss",
    ]);
    expect(skipped).toEqual([
      "Sardines",
      "Quantity: 24",
      expect.stringMatching(/^Date: \d+ \w{3} 2026, \d\d:\d\d$/),
      "Source: Melchior",
      "Upload failed",
      "Not sent because the record before it was refused. Enter the purchase again.",
      "Dismiss",
    ]);
    expect(screen.queryByText("Retry")).toBeNull();
    expect(cardIds()).toEqual([]);
  });

  it("F4: not_allowed shows its text and Dismiss only; the raw server message never shows", async () => {
    const f = failedRow({
      id: idN(1),
      reason: "not_allowed",
      error_code: "42501",
      error_message: "RAW new row violates row-level security policy",
      http_status: 403,
    });
    await mount({ setup: (h) => h.db.applyServerRows("failed_uploads", [f]) });
    await screen.findByText("This kind of change is not allowed.");
    expect(screen.queryByText("Retry")).toBeNull();
    expect(screen.getByText("Dismiss")).toBeTruthy();
    expect(screenText()).not.toContain("RAW");
    expect(screenText()).not.toContain("row-level");
  });

  it("F5: the heading, failed entries and submissions are in one FlatList", async () => {
    const sid = idN(7);
    const f = failedRow({ id: idN(1) });
    await mount({
      setup: (h) => {
        seed(h, sub({ id: sid }));
        h.db.applyServerRows("failed_uploads", [f]);
      },
    });
    const list = await screen.findByTestId("submissions-list");
    expect(
      within(list).getByRole("header", { name: "Failed uploads" }),
    ).toBeTruthy();
    expect(within(list).getByTestId(`failed-${idN(1)}`)).toBeTruthy();
    expect(within(list).getByTestId(`submission-${sid}`)).toBeTruthy();
  });
});

// ---- G. retry ------------------------------------------------------------------------------------

describe("G. retry", () => {
  const RETRY = "Retry upload of Tomato Paste 400g";
  const DISMISS = "Dismiss upload of Tomato Paste 400g";

  it("G1: Retry calls retryFailedPhoto once, the entry goes and a new waiting card appears at the original date", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    const { h } = await mount({
      setup: async (hh) => void (made = await makeFailedPhoto(hh)),
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    const spy = jest.spyOn(h.layer.submissions, "retryFailedPhoto");
    // Storage is out of reach for now, so the new photo row stays pending.
    h.server.failNext(isStorage, "throw", 50);
    await press(RETRY);
    await until(() => screen.queryByTestId(`failed-${made.failedId}`) === null);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(made.failedId);
    await screen.findByText("Waiting to upload");
    // The refused old row stays in the local table until the next sync checkpoint
    // (decision 16), so it is left out here.
    const ids = cardIds().filter((i) => i !== made.id);
    expect(ids).toHaveLength(1);
    expect(cardTexts(ids[0]!)).toContain("Date: 14 Nov 2026, 09:00");
    expect(cardTexts(ids[0]!)).toContain("Waiting to upload");
    const photos = h.db.rows("photo_uploads");
    expect(photos.find((r) => r.id === made.id)).toBeUndefined();
    expect(photos.find((r) => r.id === ids[0])).toMatchObject({
      status: "pending",
      local_path: made.uri,
    });
    expect(screen.queryByText("Upload failed")).toBeNull();
  });

  it("G2: three quick presses call the data layer once; Retrying... shows and Dismiss is disabled", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const calls: string[] = [];
    const { h } = await mount({
      setup: async (hh) => void (made = await makeFailedPhoto(hh)),
      wrap: (layer) => ({
        ...layer,
        submissions: {
          ...layer.submissions,
          retryFailedPhoto: async (id: string) => {
            calls.push(id);
            await gate;
            return layer.submissions.retryFailedPhoto(id);
          },
        },
      }),
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    const retry = screen.getByRole("button", { name: RETRY });
    await act(async () => {
      fireEvent.press(retry);
      fireEvent.press(retry);
      fireEvent.press(retry);
    });
    expect(calls).toEqual([made.failedId]);
    expect(screen.getByText("Retrying...")).toBeTruthy();
    expect(screen.getByRole("button", { name: DISMISS })).toBeDisabled();
    expect(screen.getByRole("button", { name: RETRY })).toBeDisabled();
    await act(async () => release());
    await until(() => screen.queryByTestId(`failed-${made.failedId}`) === null);
    expect(calls).toHaveLength(1);
    expect(h.db.rows("photo_uploads")).toHaveLength(1);
    expect(
      h.db.rows("purchase_submissions").filter((r) => r.id !== made.id),
    ).toHaveLength(1);
    await until(() => cardIds().some((i) => i !== made.id));
    expect(cardIds().filter((i) => i !== made.id)).toHaveLength(1);
  });

  it("G3: with the photo file gone, Retry shows the message and goes; Dismiss stays; nothing changes", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    const { h } = await mount({
      setup: async (hh) => void (made = await makeFailedPhoto(hh)),
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    h.files.delete(made.uri);
    const before = JSON.stringify(h.db.snapshot());
    await press(RETRY);
    expect(
      await screen.findByText(
        "The photo file is gone. Dismiss this and buy again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: RETRY })).toBeNull();
    expect(screen.getByRole("button", { name: DISMISS })).toBeTruthy();
    expect(JSON.stringify(h.db.snapshot())).toBe(before);
  });

  it("G4: a ValidationError is silent; another error shows a message and the buttons work again", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    const errors: Error[] = [new Error("boom"), new ValidationError([])];
    let calls = 0;
    await mount({
      setup: async (hh) => void (made = await makeFailedPhoto(hh)),
      wrap: (layer) => ({
        ...layer,
        submissions: {
          ...layer.submissions,
          retryFailedPhoto: async () => {
            calls++;
            const e = errors.shift();
            if (e) throw e;
            return "x";
          },
        },
      }),
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    await press(RETRY);
    expect(await screen.findByText("Could not retry. Try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: RETRY })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: DISMISS })).not.toBeDisabled();
    await press(RETRY);
    await until(() => calls === 2);
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId(`failed-${made.failedId}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: RETRY })).not.toBeDisabled();
  });

  it("G5: offline, Retry queues a waiting card; later only the NEW id reaches the server", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    const { h } = await mount({
      offline: true,
      setup: async (hh) => void (made = await makeFailedPhoto(hh)),
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    const spy = jest.spyOn(h.layer.submissions, "retryFailedPhoto");
    await press(RETRY);
    await until(
      () => spy.mock.calls.length === 1 && cardIds().some((i) => i !== made.id),
    );
    const newId = cardIds().find((i) => i !== made.id)!;
    expect(cardTexts(newId).slice(-1)).toContain("Waiting to upload");
    // The photo runner uploads the new photo; the submission is then let through.
    await until(() =>
      h.server.requests.some((r) => isStorage(r) && r.path.includes(newId)),
    );
    await untilStatus(h.db, newId, "uploaded");
    await act(async () => {
      await h.layer.connector.uploadData(h.db);
    });
    await until(() => cardTexts(newId).includes("Uploaded"));
    expect(cardTexts(newId).slice(-2)).toEqual([
      "Uploaded",
      "Pending approval",
    ]);
    expect(Object.keys(h.server.tables.purchase_submissions ?? {})).toEqual([
      newId,
    ]);
  });
});

// ---- H. dismiss ------------------------------------------------------------------------------------------

describe("H. dismiss", () => {
  const DISMISS = "Dismiss upload of Tomato Paste 400g";
  const NEVER_SENT =
    "This record was never sent to the Admin and will be removed from this phone. This cannot be undone.";

  const alertSpy = () =>
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  type Button = { text?: string; style?: string; onPress?: () => void };
  const buttonsOf = (spy: jest.SpyInstance) =>
    (spy.mock.calls.at(-1)![2] ?? []) as Button[];

  it.each([
    ["rejected", NEVER_SENT],
    ["skipped", NEVER_SENT],
    ["not_allowed", NEVER_SENT],
  ])(
    "H1: %s asks first with the exact message; Cancel changes nothing",
    async (reason, message) => {
      let failedId = "";
      const { h } = await mount({
        setup: (hh) => void (failedId = String(seedFailed(hh, reason).f.id)),
      });
      await screen.findByTestId(`failed-${failedId}`);
      const spy = alertSpy();
      const before = JSON.stringify(h.db.snapshot());
      await press(DISMISS);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toBe("Dismiss this upload?");
      expect(spy.mock.calls[0]![1]).toBe(message);
      expect(buttonsOf(spy).map((b) => b.text)).toEqual(["Cancel", "Dismiss"]);
      expect(buttonsOf(spy)[1]!.style).toBe("destructive");
      await act(async () => buttonsOf(spy)[0]!.onPress?.());
      expect(screen.getByTestId(`failed-${failedId}`)).toBeTruthy();
      expect(JSON.stringify(h.db.snapshot())).toBe(before);
    },
  );

  it("H1: a photo failure has its own message", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    await mount({ setup: async (h) => void (made = await makeFailedPhoto(h)) });
    await screen.findByTestId(`failed-${made.failedId}`);
    const spy = alertSpy();
    await press(DISMISS);
    expect(spy.mock.calls[0]![1]).toBe(
      "The purchase and its photo will be deleted from this phone. This cannot be undone.",
    );
  });

  it("H2: confirming removes that entry only; a photo failure also removes its queue row and file", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    let other = "";
    const { h } = await mount({
      setup: async (hh) => {
        made = await makeFailedPhoto(hh);
        other = String(seedFailed(hh, "rejected", { id: idN(900) }).f.id);
      },
    });
    await screen.findByTestId(`failed-${made.failedId}`);
    const spy = alertSpy();
    await fireEvent.press(
      within(screen.getByTestId(`failed-${made.failedId}`)).getByRole(
        "button",
        { name: DISMISS },
      ),
    );
    await act(async () => buttonsOf(spy)[1]!.onPress?.());
    await until(() => screen.queryByTestId(`failed-${made.failedId}`) === null);
    expect(screen.getByTestId(`failed-${other}`)).toBeTruthy();
    expect(h.db.rows("failed_uploads").map((r) => r.id)).toEqual([other]);
    expect(h.db.rows("photo_uploads")).toHaveLength(0);
    expect(h.files.has(made.uri)).toBe(false);
  });

  it("H2: dismissing the item row of a new item pair keeps the submission entry", async () => {
    const { h } = await mount({ setup: (hh) => makeNewItemPair(hh) });
    await screen.findByText("Failed uploads");
    const itemFailed = (await h.layer.failedUploads.list()).find(
      (f) => f.tableName === "items",
    )!;
    const subFailed = (await h.layer.failedUploads.list()).find(
      (f) => f.tableName === "purchase_submissions",
    )!;
    const spy = alertSpy();
    await press("Dismiss upload of New item: Sardines");
    await act(async () => buttonsOf(spy)[1]!.onPress?.());
    await until(() => screen.queryByTestId(`failed-${itemFailed.id}`) === null);
    expect(screen.getByTestId(`failed-${subFailed.id}`)).toBeTruthy();
  });

  it("H3: confirming twice calls dismiss once", async () => {
    let failedId = "";
    const { h } = await mount({
      setup: (hh) => void (failedId = String(seedFailed(hh, "rejected").f.id)),
    });
    await screen.findByTestId(`failed-${failedId}`);
    const dismiss = jest.spyOn(h.layer.failedUploads, "dismiss");
    const spy = alertSpy();
    await press(DISMISS);
    const confirm = buttonsOf(spy)[1]!;
    await act(async () => {
      confirm.onPress?.();
      confirm.onPress?.();
    });
    await until(() => screen.queryByTestId(`failed-${failedId}`) === null);
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(failedId);
  });

  it("H4: a failing dismiss shows a message and keeps the entry", async () => {
    let failedId = "";
    const { h } = await mount({
      setup: (hh) => void (failedId = String(seedFailed(hh, "rejected").f.id)),
    });
    await screen.findByTestId(`failed-${failedId}`);
    jest
      .spyOn(h.layer.failedUploads, "dismiss")
      .mockRejectedValueOnce(new Error("disk"));
    const spy = alertSpy();
    await press(DISMISS);
    await act(async () => buttonsOf(spy)[1]!.onPress?.());
    expect(
      await screen.findByText("Could not dismiss. Try again."),
    ).toBeTruthy();
    expect(screen.getByTestId(`failed-${failedId}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: DISMISS })).not.toBeDisabled();
  });
});

// ---- I. Intake home link ---------------------------------------------------------------------------------------

describe("I. Intake home link", () => {
  const LINE = (n: number) => `${n} failed to upload. See My submissions.`;

  it("I1: the line is a link; three taps add one stack entry; Back returns to /intake", async () => {
    await mount({
      url: "/intake",
      setup: (h) => void seedFailed(h, "rejected"),
    });
    const link = await screen.findByRole("link", { name: LINE(1) });
    expect(minHeight(link)).toBeGreaterThanOrEqual(MIN_TOUCH);
    await act(async () => {
      fireEvent.press(link);
      fireEvent.press(link);
      fireEvent.press(link);
    });
    await screen.findByText("Failed uploads");
    expect(screen).toHavePathname("/intake/submissions");
    await press("Back");
    await screen.findByText("Intake home");
    expect(screen).toHavePathname("/intake");
  });

  it("I2: dismissing every failed entry then going back shows All synced and no failed line", async () => {
    let ids: string[] = [];
    await mount({
      url: "/intake",
      setup: (h) =>
        void (ids = [seedFailed(h, "rejected"), seedFailed(h, "skipped")].map(
          (x) => String(x.f.id),
        )),
    });
    await fireEvent.press(await screen.findByRole("link", { name: LINE(2) }));
    await screen.findByText("Failed uploads");
    const spy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    for (const id of ids) {
      await fireEvent.press(
        within(screen.getByTestId(`failed-${id}`)).getByRole("button", {
          name: /^Dismiss upload of/,
        }),
      );
      const buttons = spy.mock.calls.at(-1)![2] as { onPress?: () => void }[];
      await act(async () => buttons[1]!.onPress?.());
      await until(() => screen.queryByTestId(`failed-${id}`) === null);
    }
    expect(screen.queryByText("Failed uploads")).toBeNull();
    await press("Back");
    expect(await screen.findByText("All synced")).toBeTruthy();
    expect(screen.queryByText(/failed to upload/)).toBeNull();
  });

  it.each([
    ["1 photo failure", 1, async (h: H) => void (await makeFailedPhoto(h))],
    ["a new item pair", 2, async (h: H) => makeNewItemPair(h)],
    [
      "a mix",
      3,
      async (h: H) => {
        await makeNewItemPair(h);
        await makeFailedPhoto(h, 2);
      },
    ],
  ])(
    "I3: the home count equals the Failed uploads entries for %s",
    async (_n, count, setup) => {
      await mount({ url: "/intake", setup });
      await fireEvent.press(
        await screen.findByRole("link", { name: LINE(count) }),
      );
      await screen.findByText("Failed uploads");
      expect(failedIds()).toHaveLength(count);
    },
  );
});

const minHeight = (el: { props: { style?: unknown } }) =>
  Number(flat(el).minHeight ?? 0);

// ---- J. accessibility and layout ------------------------------------------------------------------------------

describe("J. accessibility and layout", () => {
  it("J1: every button has role, label and at least 48 high; Retry and Dismiss name the item", async () => {
    let made!: Awaited<ReturnType<typeof makeFailedPhoto>>;
    const rid = randomUUID();
    await mount({
      setup: async (h) => {
        made = await makeFailedPhoto(h);
        seed(
          h,
          sub({
            id: rid,
            status: "rejected",
            rejection_reason: "z".repeat(250),
          }),
        );
      },
    });
    await screen.findByTestId(`submission-${rid}`);
    const all = screen.getAllByRole("button");
    const labels = all.map((b) => b.props.accessibilityLabel as string);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Retry upload of Tomato Paste 400g",
        "Dismiss upload of Tomato Paste 400g",
        "Show full reason",
        "Back",
      ]),
    );
    for (const b of all) {
      expect(String(b.props.accessibilityLabel).length).toBeGreaterThan(0);
      expect(minHeight(b)).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
    await press("Show full reason");
    const less = screen.getByRole("button", { name: "Show less" });
    expect(minHeight(less)).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(made.id).toBeTruthy();
  });

  it("J2: cards are Views with testIDs of separate lines; the failed heading is a header", async () => {
    const id = randomUUID();
    const f = failedRow({ id: idN(1) });
    await mount({
      setup: (h) => {
        seed(h, sub({ id }));
        h.db.applyServerRows("failed_uploads", [f]);
      },
    });
    const c = await screen.findByTestId(`submission-${id}`);
    expect(texts(c).length).toBeGreaterThanOrEqual(5);
    expect(c.props.accessible).not.toBe(true);
    expect(texts(c)[0]).toBe("Tomato Paste 400g");
    expect(screen.getByRole("header", { name: "Failed uploads" })).toBeTruthy();
    expect(screen.getByTestId(`failed-${idN(1)}`)).toBeTruthy();
  });

  it("J3: a long name and reason wrap: no fixed heights", async () => {
    const id = randomUUID();
    const name = "N".repeat(120);
    await mount({
      setup: (h) => {
        h.db.applyServerRows("items", [{ ...TOMATO, id: idN(77), name }]);
        seed(
          h,
          sub({
            id,
            item_id: idN(77),
            status: "rejected",
            rejection_reason: "r".repeat(500),
          }),
        );
      },
    });
    const c = await screen.findByTestId(`submission-${id}`);
    expect(texts(c)[0]).toBe(name);
    expect(flat(c).height).toBeUndefined();
    for (const n of within(c).queryAllByText(/./)) {
      expect(flat(n).height).toBeUndefined();
      expect(flat(n).numberOfLines).toBeUndefined();
      expect(n.props.numberOfLines).toBeUndefined();
    }
  });
});

// ---- K. large list ----------------------------------------------------------------------------------------------------

describe("K. large list", () => {
  it("K1: 1,000 rows render a window of cards, newest first", async () => {
    const base = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 1000 }, (_, i) =>
      sub({
        id: idN(i + 1),
        captured_at: new Date(base + i * 60000).toISOString(),
        quantity: i + 1,
      }),
    );
    await mount({ setup: (h) => seed(h, ...rows) });
    const list = await screen.findByTestId("submissions-list");
    expect(list.props.initialNumToRender).toBe(10);
    expect(list.props.windowSize).toBe(5);
    const ids = cardIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThan(40);
    expect(ids[0]).toBe(idN(1000));
  });
});
