import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makolaUnitCost } from "@fifostockpos/shared";
import { router } from "expo-router";
import { BackHandler } from "react-native";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  testRouter,
} from "expo-router/testing-library";
import { ACCOUNTS, makeEnv, seedStore } from "../auth/testing/harness";
import { AuthError, type DataLayerPort } from "../auth/types";
import { deletePhotoFile } from "../components/LiveCamera";
import {
  fireCameraReady,
  resetCameraMock,
  setPermission,
} from "../components/LiveCamera/testing/camera-mock";
import { memfs } from "../components/LiveCamera/testing/files-mock";
import {
  getCurrentPositionAsync,
  position,
  resetLocationMock,
} from "../components/LiveCamera/testing/location-mock";
import { resetManipulatorMock } from "../components/LiveCamera/testing/manipulator-mock";
import { createDataLayer, type DataLayer } from "../db/data-layer";
import { FakeDatabase } from "../db/testing/fake-database";
import { FakeServer } from "../db/testing/fake-server";
import { FakeSession, SUPABASE_URL, UUID_V4 } from "../db/testing/harness";
import type { PhotoFiles } from "../db/types";
import { formatGhs } from "../money/ghs";
import { setAuthServiceForTests } from "../runtime";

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

const NOW = "2026-11-14T10:00:00.000Z";
const LATER = "2026-11-14T10:05:00.000Z";
const SAVED_TEXT = "Purchase saved. It will go to the Admin for approval.";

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
const OLD = {
  id: "10000000-0000-4000-8000-000000000003",
  name: "Old Tomato Sauce",
  barcode: null,
  unit: "tin",
  active: 0,
};

/** The queue's file access: every file is there and reads fine (the phone's real files are memfs). */
const queueFiles: PhotoFiles = {
  exists: () => true,
  read: async () => new Uint8Array([255, 216, 255, 1]),
  size: () => 4,
  delete: () => undefined,
};

interface Ctx {
  db: FakeDatabase;
  fetchSpy: jest.Mock;
  layer: DataLayer;
  env: ReturnType<typeof makeEnv>;
}

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date(NOW),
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
  resetCameraMock();
  resetLocationMock();
  resetManipulatorMock();
  memfs.reset();
  setPermission("granted");
});
afterEach(() => {
  setAuthServiceForTests(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function mount(
  opts: {
    items?: Record<string, unknown>[];
    url?: string;
    offline?: boolean;
    wrap?: (layer: DataLayer) => DataLayerPort;
    noLayer?: boolean;
  } = {},
): Promise<Ctx> {
  const db = new FakeDatabase();
  const server = new FakeServer();
  const fetchSpy = jest.fn(server.fetch);
  const layer = createDataLayer({
    db,
    session: new FakeSession(ACCOUNTS.buyer.id),
    fetch: fetchSpy,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => randomUUID(),
    photoFiles: queueFiles,
  });
  db.applyServerRows("items", opts.items ?? [TOMATO, RICE, OLD]);
  const env = makeEnv({ dataLayer: opts.wrap ? opts.wrap(layer) : layer });
  seedStore(env.store, ACCOUNTS.buyer);
  if (opts.offline) env.client.failAll = new AuthError("offline");
  if (opts.noLayer)
    jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
  setAuthServiceForTests(env.service);
  await renderRouter("./app", { initialUrl: opts.url ?? "/intake/makola" });
  return { db, fetchSpy, layer, env };
}

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.changeText(screen.getByLabelText(label), value);
const buttons = () =>
  screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
const submissionRows = (db: FakeDatabase) => db.rows("purchase_submissions");
const queueRows = (db: FakeDatabase) => db.rows("photo_uploads");
const photoFiles = () => memfs.list();

/** Camera ready, shutter, then "Use photo"; waits for the form. */
async function takePhoto() {
  await screen.findByTestId("camera-preview");
  await act(async () => fireCameraReady());
  await press("Take photo");
  await screen.findByText("Use photo");
  await press("Use photo");
  await screen.findByRole("header", { name: "Makola" });
}
const takeToReview = async () => {
  await screen.findByTestId("camera-preview");
  await act(async () => fireCameraReady());
  await press("Take photo");
  await screen.findByText("Use photo");
};

async function pick(name = "Tomato Paste 400g", unit = "400g tin") {
  await press("Choose item");
  await type("Search items", name.slice(0, 4));
  await screen.findByRole("button", { name: `${name}, ${unit}` });
  await press(`${name}, ${unit}`);
  await screen.findByText(`Item: ${name}`);
}
const fill = async (quantity: string, total: string) => {
  await type("Quantity", quantity);
  await type("Total paid (GHS)", total);
};
const submit = () => press("Submit for approval");
async function fullForm(quantity = "3", total = "10.00") {
  await takePhoto();
  await pick();
  await fill(quantity, total);
}

const visibleText = () =>
  screen
    .queryAllByText(/./)
    .map((n) => [n.props.children].flat(5).join(""))
    .join("\n")
    .replaceAll("fifostockpos", "");

type Json = {
  type: string;
  props?: Record<string, unknown>;
  children?: unknown;
};
const findHost = (node: unknown, type: string): Json | null => {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const c of node) {
      const hit = findHost(c, type);
      if (hit) return hit;
    }
    return null;
  }
  const n = node as Json;
  return n.type === type ? n : findHost(n.children, type);
};

const minHeightOf = (el: { props: { style?: unknown } }) =>
  Math.max(
    0,
    ...(
      ([] as unknown[]).concat(el.props.style).flat(5).filter(Boolean) as {
        minHeight?: number;
      }[]
    ).map((s) => s.minHeight ?? 0),
  );

const FORBIDDEN =
  /selling price|retail price|margin|profit|cost history|stock|batch/i;

describe("A. opening, camera first", () => {
  it("A1: opens the live camera and no other screen text", async () => {
    await mount();
    await screen.findByTestId("camera-preview");
    expect(buttons()).toEqual(["Take photo", "Cancel"]);
    expect(screen.queryByText("Makola")).toBeNull();
    expect(visibleText()).not.toMatch(FORBIDDEN);
  });

  it("A2: no Item, Quantity or Total paid field and no Submit before a photo", async () => {
    await mount();
    await screen.findByTestId("camera-preview");
    for (const label of ["Item", "Quantity", "Total paid (GHS)"])
      expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByText("Quantity")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Submit for approval" }),
    ).toBeNull();
    // also while the shot is in review
    await takeToReview();
    expect(screen.queryByLabelText("Quantity")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Submit for approval" }),
    ).toBeNull();
  });

  it("A3: Cancel on the camera returns to /intake", async () => {
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("Makola");
    await screen.findByTestId("camera-preview");
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("A3: opened as the first URL, Cancel lands on /intake", async () => {
    await mount();
    await screen.findByTestId("camera-preview");
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("A4: hardware back on the camera step returns to /intake and leaves no file", async () => {
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await testRouter.push("/intake/makola");
    await takeToReview();
    expect(photoFiles()).toHaveLength(1);
    await testRouter.back();
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    expect(photoFiles()).toEqual([]);
  });

  it("A5: no data layer shows the alert and Back, and no camera", async () => {
    await mount({ noLayer: true });
    expect(
      await screen.findByText(
        "Intake is not available. Sign out and sign in again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("camera-preview")).toBeNull();
    expect(buttons()).toEqual(["Back"]);
    await press("Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
  });
});

describe("B. the form after a photo", () => {
  it("B1: heading, photo, location, buttons in order, fields with keyboards", async () => {
    await mount();
    await takePhoto();
    const photo = screen.getByRole("image", { name: "Photo taken" });
    expect(photo.props.accessibilityLabel).toBe("Photo taken");
    expect(screen.getByText("Location saved")).toBeTruthy();
    expect(buttons()).toEqual([
      "Retake photo",
      "Choose item",
      "Submit for approval",
      "Cancel",
    ]);
    expect(screen.getByLabelText("Quantity").props.keyboardType).toBe(
      "number-pad",
    );
    expect(screen.getByLabelText("Total paid (GHS)").props.keyboardType).toBe(
      "decimal-pad",
    );
    expect(visibleText()).not.toMatch(FORBIDDEN);
    expect(screen.queryByText(/gallery|library/i)).toBeNull();
  });

  it("B1: without GPS the form says so and the photo is still usable", async () => {
    getCurrentPositionAsync.mockResolvedValue(null);
    await mount();
    await takePhoto();
    expect(
      screen.getByText("Location not available. You can still use this photo."),
    ).toBeTruthy();
    expect(screen.queryByText("Location saved")).toBeNull();
  });

  it("B2: Retake replaces the file, keeps the values; Cancel in the retake keeps the old photo", async () => {
    await mount();
    await takePhoto();
    const first = photoFiles();
    expect(first).toHaveLength(1);
    await pick();
    await fill("3", "10.00");
    // Cancel inside the retake camera
    await press("Retake photo");
    await screen.findByTestId("camera-preview");
    await press("Cancel");
    await screen.findByRole("header", { name: "Makola" });
    expect(photoFiles()).toEqual(first);
    expect(screen.getByLabelText("Quantity").props.value).toBe("3");
    // A real retake
    await press("Retake photo");
    await act(async () => fireCameraReady());
    await press("Take photo");
    await screen.findByText("Use photo");
    await press("Use photo");
    await screen.findByRole("header", { name: "Makola" });
    const second = photoFiles();
    expect(second).toHaveLength(1);
    expect(second[0]).not.toBe(first[0]);
    expect(screen.getByLabelText("Quantity").props.value).toBe("3");
    expect(screen.getByLabelText("Total paid (GHS)").props.value).toBe("10.00");
    expect(screen.getByText("Item: Tomato Paste 400g")).toBeTruthy();
  });

  it("B3: the second photo's capturedAt and GPS are the ones saved", async () => {
    const ctx = await mount();
    await takePhoto();
    await pick();
    await fill("3", "10.00");
    jest.setSystemTime(new Date(LATER));
    getCurrentPositionAsync.mockResolvedValue(position(6.1, 1.2));
    await press("Retake photo");
    await act(async () => fireCameraReady());
    await press("Take photo");
    await screen.findByText("Use photo");
    await press("Use photo");
    await screen.findByRole("header", { name: "Makola" });
    await submit();
    await screen.findByText(SAVED_TEXT);
    const row = submissionRows(ctx.db)[0]!;
    expect(row.captured_at).toBe(LATER);
    expect(row.gps_latitude).toBe(6.1);
    expect(row.gps_longitude).toBe(1.2);
  });
});

describe("C. item list", () => {
  it("C1: Choose item opens the search; Back returns with values kept", async () => {
    await mount();
    await takePhoto();
    await fill("4", "2.50");
    await press("Choose item");
    expect(screen.getByLabelText("Search items")).toBeTruthy();
    expect(screen.getByPlaceholderText("Item name")).toBeTruthy();
    expect(screen.getByText("Type part of the item name")).toBeTruthy();
    await press("Back");
    expect(screen.getByLabelText("Quantity").props.value).toBe("4");
    expect(screen.getByLabelText("Total paid (GHS)").props.value).toBe("2.50");
  });

  it("C2: case-insensitive substring, trimmed, ordered, no inactive items", async () => {
    await mount({
      items: [
        TOMATO,
        RICE,
        OLD,
        { ...RICE, id: randomUUID(), name: "Tomato Ketchup", unit: "bottle" },
      ],
    });
    await takePhoto();
    await press("Choose item");
    await type("Search items", "  tom ");
    await screen.findByRole("button", { name: "Tomato Ketchup, bottle" });
    const labels = () => buttons().filter((b: string) => /Tomato|Old/.test(b));
    expect(labels()).toEqual([
      "Tomato Ketchup, bottle",
      "Tomato Paste 400g, 400g tin",
    ]);
    await type("Search items", "TOM");
    await screen.findByRole("button", { name: "Tomato Paste 400g, 400g tin" });
    expect(screen.queryByText(/Old Tomato/)).toBeNull();
  });

  it("C2: % and _ match literally", async () => {
    await mount({
      items: [
        { ...RICE, id: randomUUID(), name: "Sale 50% Off", unit: "bag" },
        { ...RICE, id: randomUUID(), name: "Sale 500 Off", unit: "bag" },
      ],
    });
    await takePhoto();
    await press("Choose item");
    await type("Search items", "50%");
    await screen.findByRole("button", { name: "Sale 50% Off, bag" });
    expect(
      screen.queryByRole("button", { name: "Sale 500 Off, bag" }),
    ).toBeNull();
  });

  it("C3: no match and more than 50 matches", async () => {
    const many = Array.from({ length: 55 }, (_, i) => ({
      ...RICE,
      id: randomUUID(),
      name: `Bean ${String(i).padStart(2, "0")}`,
      unit: "bag",
    }));
    await mount({ items: many });
    await takePhoto();
    await press("Choose item");
    await type("Search items", "xyz");
    expect(await screen.findByText('No items match "xyz"')).toBeTruthy();
    await type("Search items", "bean");
    await screen.findByText(
      "Showing the first 50. Type more letters to narrow the list.",
    );
    expect(buttons().filter((b: string) => b.startsWith("Bean "))).toHaveLength(
      50,
    );
  });

  it("C4: choosing an item shows name and unit, the button reads Change item; no barcode needed", async () => {
    await mount();
    await takePhoto();
    await pick("Rice 5kg", "5kg bag");
    expect(screen.getByText("Unit: 5kg bag")).toBeTruthy();
    expect(buttons()).toEqual([
      "Retake photo",
      "Change item",
      "Submit for approval",
      "Cancel",
    ]);
    expect(screen.queryByText(/Barcode/)).toBeNull();
  });

  it("C5: the search only calls items.search with activeOnly", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.items, "search");
    await takePhoto();
    await press("Choose item");
    await type("Search items", "rice");
    await screen.findByRole("button", { name: "Rice 5kg, 5kg bag" });
    for (const call of spy.mock.calls)
      expect(call[1]).toMatchObject({ activeOnly: true });
    expect(spy).toHaveBeenCalled();
  });
});

describe("D. quantity, total paid and the live unit cost", () => {
  it("D1: no item gives Choose the item, and all errors show at once", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    await takePhoto();
    await submit();
    expect(screen.getByText("Choose the item")).toBeTruthy();
    expect(screen.getByText("Enter the quantity")).toBeTruthy();
    expect(screen.getByText("Enter the total paid")).toBeTruthy();
    for (const t of [
      "Choose the item",
      "Enter the quantity",
      "Enter the total paid",
    ])
      expect(screen.getByText(t).props.accessibilityRole).toBe("alert");
    expect(spy).not.toHaveBeenCalled();
    expect(submissionRows(ctx.db)).toHaveLength(0);
    await type("Quantity", "2");
    expect(screen.queryByText("Enter the quantity")).toBeNull();
    expect(screen.getByText("Enter the total paid")).toBeTruthy();
  });

  it.each([
    ["3", 3],
    [" 7 ", 7],
    ["007", 7],
    ["9007199254740991", 9007199254740991],
  ])("D2: quantity %j is accepted as %i", async (text, value) => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    await takePhoto();
    await pick();
    await fill(text, "10");
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(spy.mock.calls[0]![0].quantity).toBe(value);
  });

  it.each([
    ["", "Enter the quantity"],
    ["0", "Quantity must be a whole number of 1 or more"],
    ["-3", "Quantity must be a whole number of 1 or more"],
    ["1.5", "Quantity must be a whole number of 1 or more"],
    ["1e3", "Quantity must be a whole number of 1 or more"],
    ["1,000", "Quantity must be a whole number of 1 or more"],
    ["abc", "Quantity must be a whole number of 1 or more"],
    ["9007199254740992", "Quantity is too large"],
  ])("D2: quantity %j shows %s", async (text, error) => {
    const ctx = await mount();
    await takePhoto();
    await pick();
    await fill(text, "10");
    await submit();
    expect(screen.getByText(error)).toBeTruthy();
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });

  it.each([
    ["10.00", 1000],
    ["10", 1000],
    ["10.5", 1050],
    [".5", 50],
    ["0.01", 1],
    [" 1250.00 ", 125000],
    ["1.15", 115],
    ["90071992547409.91", 9007199254740991],
  ])("D3: total paid %j is saved as %i pesewas", async (text, pesewas) => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    await takePhoto();
    await pick();
    await fill("1", text);
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(spy.mock.calls[0]![0].totalPaid).toBe(pesewas);
    expect(submissionRows(ctx.db)[0]!.total_paid).toBe(pesewas);
  });

  it.each([
    ["", "Enter the total paid"],
    ["   ", "Enter the total paid"],
    ["0", "Total paid must be more than 0"],
    ["0.00", "Total paid must be more than 0"],
    [".0", "Total paid must be more than 0"],
    ["12.505", "Use at most 2 decimal places"],
    ["12.500", "Use at most 2 decimal places"],
    ["1,250.00", "Do not use commas. Write 12.50"],
    ["12,50", "Do not use commas. Write 12.50"],
    ["90071992547409.92", "Total paid is too large"],
    ["99999999999999999999", "Total paid is too large"],
    ["-5", "Enter the total paid as a number, for example 12.50"],
    ["+12", "Enter the total paid as a number, for example 12.50"],
    ["abc", "Enter the total paid as a number, for example 12.50"],
    [".", "Enter the total paid as a number, for example 12.50"],
    ["1e3", "Enter the total paid as a number, for example 12.50"],
    ["GHS 12", "Enter the total paid as a number, for example 12.50"],
    ["₵12", "Enter the total paid as a number, for example 12.50"],
    ["１２", "Enter the total paid as a number, for example 12.50"],
  ])("D3: total paid %j shows %s and saves nothing", async (text, error) => {
    const ctx = await mount();
    await takePhoto();
    await pick();
    await fill("1", text);
    await submit();
    const shown = screen.getByText(error);
    expect(shown.props.accessibilityRole).toBe("alert");
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(queueRows(ctx.db)).toHaveLength(0);
  });

  it("D4: You entered shows only while the total paid is valid", async () => {
    await mount();
    await takePhoto();
    await type("Total paid (GHS)", "10");
    expect(screen.getByText("You entered GHS 10.00")).toBeTruthy();
    await type("Total paid (GHS)", "10.005");
    expect(screen.queryByText(/You entered/)).toBeNull();
  });

  it.each([
    ["10.00", "3", "Unit cost: GHS 3.33"],
    ["20.00", "3", "Unit cost: GHS 6.67"],
    ["0.10", "4", "Unit cost: GHS 0.03"],
    ["0.05", "2", "Unit cost: GHS 0.03"],
    ["5.00", "2", "Unit cost: GHS 2.50"],
    ["90071992547409.91", "1", "Unit cost: GHS 90071992547409.91"],
  ])("D5: total %s and quantity %s show %s", async (total, quantity, line) => {
    await mount();
    await takePhoto();
    await fill(quantity, total);
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText(/rounds to GHS 0.00/)).toBeNull();
  });

  it.each([
    ["0.01", "3"],
    ["0.01", "9007199254740991"],
  ])(
    "D5: total %s and quantity %s show GHS 0.00 and the notice",
    async (total, quantity) => {
      await mount();
      await takePhoto();
      await fill(quantity, total);
      expect(screen.getByText("Unit cost: GHS 0.00")).toBeTruthy();
      expect(
        screen.getByText(
          "The unit cost rounds to GHS 0.00. Check the quantity and the total paid.",
        ),
      ).toBeTruthy();
    },
  );

  it("D5: the unit cost changes while typing and goes when a field is invalid", async () => {
    await mount();
    await takePhoto();
    expect(screen.queryByText(/Unit cost:/)).toBeNull();
    await type("Total paid (GHS)", "10.00");
    expect(screen.queryByText(/Unit cost:/)).toBeNull();
    await type("Quantity", "4");
    expect(screen.getByText("Unit cost: GHS 2.50")).toBeTruthy();
    await type("Quantity", "3");
    expect(screen.getByText("Unit cost: GHS 3.33")).toBeTruthy();
    await type("Quantity", "0");
    expect(screen.queryByText(/Unit cost:/)).toBeNull();
    await type("Quantity", "3");
    await type("Total paid (GHS)", "abc");
    expect(screen.queryByText(/Unit cost:/)).toBeNull();
  });

  it("D6: property: the shown line is the database formula, over 1..60 and 1..12", async () => {
    await mount();
    await takePhoto();
    for (let total = 1; total <= 60; total++) {
      for (let qty = 1; qty <= 12; qty++) {
        const expected = Number(
          (2n * BigInt(total) + BigInt(qty)) / (2n * BigInt(qty)),
        );
        expect(makolaUnitCost(total, qty)).toBe(expected);
        expect(Number.isInteger(expected)).toBe(true);
        await fireEvent.changeText(
          screen.getByLabelText("Quantity"),
          String(qty),
        );
        await fireEvent.changeText(
          screen.getByLabelText("Total paid (GHS)"),
          `${Math.floor(total / 100)}.${String(total % 100).padStart(2, "0")}`,
        );
        expect(
          screen.getByText(`Unit cost: ${formatGhs(expected)}`),
        ).toBeTruthy();
      }
    }
  }, 120000);

  it("D7: the only money on screen is typed text, You entered and Unit cost", async () => {
    await mount();
    await takePhoto();
    await pick();
    await fill("3", "10.00");
    const money = visibleText()
      .split("\n")
      .filter((l) => /GHS \d|pesewa/.test(l));
    expect(money.sort()).toEqual(
      ["Unit cost: GHS 3.33", "You entered GHS 10.00"].sort(),
    );
  });
});

describe("E. saving", () => {
  it("E1: records once with integer pesewas; the stored row comes from the photo", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    await fullForm("3", "10.00");
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0]![0];
    expect(arg.itemId).toBe(TOMATO.id);
    expect(arg.quantity).toBe(3);
    expect(arg.totalPaid).toBe(1000);
    expect(arg.id).toMatch(UUID_V4);
    expect(arg.photo.capturedAt).toBe(NOW);
    expect(arg.photo.gps).toEqual({ latitude: 5.6037, longitude: -0.187 });
    expect(arg.photo.path).toBe(photoFiles()[0]);
    expect(arg).not.toHaveProperty("buyerId");
    expect(arg).not.toHaveProperty("unitCost");
    const rows = submissionRows(ctx.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: arg.id,
      mode: "makola",
      item_id: TOMATO.id,
      quantity: 3,
      unit_cost: 333,
      total_paid: 1000,
      photo_path: `${ACCOUNTS.buyer.id}/${arg.id}.jpg`,
      captured_at: NOW,
      gps_latitude: 5.6037,
      gps_longitude: -0.187,
      status: "pending",
    });
    for (const k of ["quantity", "unit_cost", "total_paid"])
      expect(Number.isInteger(rows[0]![k])).toBe(true);
    expect(queueRows(ctx.db)).toHaveLength(1);
  });

  it("E2: a photo without GPS saves with both GPS columns null", async () => {
    getCurrentPositionAsync.mockResolvedValue(null);
    const ctx = await mount();
    await fullForm();
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(submissionRows(ctx.db)[0]).toMatchObject({
      gps_latitude: null,
      gps_longitude: null,
    });
  });

  it("E3: a double tap in the same tick records once and shows Saving...", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    await fullForm();
    const button = screen.getByRole("button", { name: "Submit for approval" });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    await screen.findByText(SAVED_TEXT);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(queueRows(ctx.db)).toHaveLength(1);
  });

  it("E3: the button is disabled and reads Saving... from the first press", async () => {
    const ctx = await mount();
    let release: () => void = () => undefined;
    const real = ctx.layer.submissions.recordMakola.bind(ctx.layer.submissions);
    jest
      .spyOn(ctx.layer.submissions, "recordMakola")
      .mockImplementation(async (input) => {
        await new Promise<void>((r) => (release = r));
        return real(input);
      });
    await fullForm();
    await submit();
    const button = await screen.findByRole("button", { name: "Saving..." });
    expect(button.props.accessibilityState.disabled).toBe(true);
    await act(async () => release());
    await screen.findByText(SAVED_TEXT);
  });

  it("E4: a failed save shows the alert, keeps everything and retries with the same id", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer.submissions, "recordMakola");
    spy.mockRejectedValueOnce(new Error("disk full"));
    await fullForm();
    await submit();
    expect(await screen.findByText("Could not save. Try again.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Submit for approval" }).props
        .accessibilityState.disabled,
    ).toBe(false);
    expect(screen.getByLabelText("Quantity").props.value).toBe("3");
    expect(screen.getByText("Item: Tomato Paste 400g")).toBeTruthy();
    expect(photoFiles()).toHaveLength(1);
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1]![0].id).toBe(spy.mock.calls[0]![0].id);
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(queueRows(ctx.db)).toHaveLength(1);
  });

  it("E5: the id survives a retake", async () => {
    const ctx = await mount();
    const spy = jest.spyOn(ctx.layer, "newId");
    await takePhoto();
    await press("Retake photo");
    await act(async () => fireCameraReady());
    await press("Take photo");
    await screen.findByText("Use photo");
    await press("Use photo");
    await screen.findByRole("header", { name: "Makola" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("E6: a photo that is gone returns to the camera with the values kept, nothing saved", async () => {
    const ctx = await mount();
    await fullForm();
    deletePhotoFile(photoFiles()[0]!);
    await submit();
    expect(
      await screen.findByText(
        "The photo is no longer on this phone. Take it again.",
      ),
    ).toBeTruthy();
    await screen.findByTestId("camera-preview");
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(queueRows(ctx.db)).toHaveLength(0);
    await takePhoto();
    expect(screen.getByLabelText("Quantity").props.value).toBe("3");
    expect(screen.getByLabelText("Total paid (GHS)").props.value).toBe("10.00");
    expect(screen.getByText("Item: Tomato Paste 400g")).toBeTruthy();
  });

  it("E7: an item that became inactive clears the selection, keeps the rest, saves nothing", async () => {
    const ctx = await mount();
    await fullForm();
    ctx.db.applyServerRows("items", [{ ...TOMATO, active: 0 }]);
    await submit();
    expect(
      await screen.findByText(
        '"Tomato Paste 400g" is not active any more. Choose another item.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Item: Tomato Paste 400g")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose item" })).toBeTruthy();
    expect(screen.getByLabelText("Quantity").props.value).toBe("3");
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });

  it("E7: an item that is missing is refused the same way", async () => {
    const ctx = await mount();
    await fullForm();
    ctx.db.rows("items");
    jest.spyOn(ctx.layer.items, "get").mockResolvedValue(null);
    await submit();
    await screen.findByText(
      '"Tomato Paste 400g" is not active any more. Choose another item.',
    );
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });

  it("E8: success goes to /intake once, off the stack, with 1 waiting to upload; the file stays", async () => {
    const ctx = await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("Makola");
    await takePhoto();
    await pick();
    await fill("3", "10.00");
    await submit();
    expect(await screen.findByText(SAVED_TEXT)).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    expect(router.canGoBack()).toBe(false);
    expect(screen.queryByRole("header", { name: "Makola" })).toBeNull();
    // Twice now: the Intake home and the sync header (#35).
    expect(await screen.findAllByText("1 waiting to upload")).toHaveLength(2);
    expect(photoFiles()).toHaveLength(1);
    expect(submissionRows(ctx.db)).toHaveLength(1);
  });
});

describe("F. leaving without saving", () => {
  it("F1: Cancel on the form deletes the photo, saves nothing and returns", async () => {
    const ctx = await mount();
    await takePhoto();
    expect(photoFiles()).toHaveLength(1);
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(photoFiles()).toEqual([]);
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(queueRows(ctx.db)).toHaveLength(0);
  });

  it("F2: hardware back on the form deletes the photo", async () => {
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await testRouter.push("/intake/makola");
    await takePhoto();
    expect(photoFiles()).toHaveLength(1);
    await testRouter.back();
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(photoFiles()).toEqual([]);
  });

  it("F2: unmounting the screen before a save deletes the photo", async () => {
    const ctx = await mount();
    await takePhoto();
    expect(photoFiles()).toHaveLength(1);
    await act(async () => screen.unmount());
    expect(photoFiles()).toEqual([]);
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });

  it("F3: a file-delete failure never blocks leaving", async () => {
    await mount();
    await takePhoto();
    memfs.setFailDelete(true);
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(photoFiles()).toHaveLength(1);
  });
});

describe("I. leaving while a save is in flight (#142)", () => {
  /** The Android back button: the handlers the screen registered; true means it was handled. */
  const hardwareBack = () => {
    const handlers: (() => boolean | null | undefined)[] = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation(((
      _event: string,
      handler: () => boolean | null | undefined,
    ) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    }) as never);
    return async () => {
      let handled: unknown;
      await act(async () => {
        handled = handlers.at(-1)?.();
      });
      return handled === true;
    };
  };

  /** recordMakola that settles only when the test says so. */
  function gateRecord(ctx: Ctx) {
    const real = ctx.layer.submissions.recordMakola.bind(ctx.layer.submissions);
    let finish!: (ok: boolean) => void;
    const spy = jest
      .spyOn(ctx.layer.submissions, "recordMakola")
      .mockImplementation(async (input) => {
        const ok = await new Promise<boolean>((r) => (finish = r));
        if (!ok) throw new Error("disk full");
        return real(input);
      });
    return { spy, finish: (ok: boolean) => act(async () => finish(ok)) };
  }
  const startSave = async (ctx: Ctx) => {
    const gate = gateRecord(ctx);
    await fullForm();
    await submit();
    await screen.findByRole("button", { name: "Saving..." });
    await waitForCall(gate.spy);
    return gate;
  };
  const waitForCall = async (spy: jest.SpyInstance) => {
    for (let i = 0; i < 50 && spy.mock.calls.length === 0; i++)
      await act(async () => undefined);
  };

  it("I1: Cancel while Saving does nothing: the form stays, the file stays, no delete", async () => {
    const ctx = await mount();
    const gate = await startSave(ctx);
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Makola" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Saving..." })).toBeTruthy();
    expect(photoFiles()).toHaveLength(1);
    await gate.finish(true);
    await screen.findByText("Intake home");
  });

  it("I2: hardware Back while Saving is ignored: the form stays, the file stays", async () => {
    const back = hardwareBack();
    const ctx = await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("Makola");
    const gate = await startSave(ctx);
    expect(await back()).toBe(true);
    expect(screen.getByRole("header", { name: "Makola" })).toBeTruthy();
    expect(photoFiles()).toHaveLength(1);
    await gate.finish(true);
    await screen.findByText(SAVED_TEXT);
  });

  it("I3: recordMakola resolving after the Back press leaves 1 submission, 1 queue row, the file, and the saved notice", async () => {
    const back = hardwareBack();
    const ctx = await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("Makola");
    const gate = await startSave(ctx);
    const path = photoFiles()[0]!;
    await back();
    await press("Cancel");
    await gate.finish(true);
    expect(await screen.findByText(SAVED_TEXT)).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(queueRows(ctx.db)).toHaveLength(1);
    expect(photoFiles()).toEqual([path]);
  });

  it("I4: unmounting during a save that succeeds keeps the file and saves 1 row", async () => {
    const ctx = await mount();
    const gate = await startSave(ctx);
    await act(async () => screen.unmount());
    expect(photoFiles()).toHaveLength(1);
    await gate.finish(true);
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(queueRows(ctx.db)).toHaveLength(1);
    expect(photoFiles()).toHaveLength(1);
  });

  it("I5: unmounting during a save that fails leaves 0 rows and deletes the file", async () => {
    const ctx = await mount();
    const gate = await startSave(ctx);
    await act(async () => screen.unmount());
    expect(photoFiles()).toHaveLength(1);
    await gate.finish(false);
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(queueRows(ctx.db)).toHaveLength(0);
    expect(photoFiles()).toEqual([]);
  });

  it("I6: unmounting during the pre-save checks never calls recordMakola and deletes the file", async () => {
    const ctx = await mount();
    const record = jest.spyOn(ctx.layer.submissions, "recordMakola");
    let release!: () => void;
    const realGet = ctx.layer.items.get.bind(ctx.layer.items);
    const get = jest
      .spyOn(ctx.layer.items, "get")
      .mockImplementation(async (id) => {
        await new Promise<void>((r) => (release = r));
        return realGet(id);
      });
    await fullForm();
    await submit();
    await waitForCall(get);
    await act(async () => screen.unmount());
    expect(photoFiles()).toHaveLength(1);
    await act(async () => release());
    expect(record).not.toHaveBeenCalled();
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(photoFiles()).toEqual([]);
  });

  it("I7: after a failed save with the screen open, Cancel works again and deletes the photo", async () => {
    const ctx = await mount();
    const gate = await startSave(ctx);
    await gate.finish(false);
    await screen.findByText("Could not save. Try again.");
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(photoFiles()).toEqual([]);
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });

  it("I8: with no save in flight, hardware Back is not handled by the screen (it leaves and deletes the photo)", async () => {
    const back = hardwareBack();
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    await press("Makola");
    await takePhoto();
    expect(await back()).toBe(false);
    await act(async () => testRouter.back());
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(photoFiles()).toEqual([]);
  });

  it("I9: a delete failure while leaving after a failed unmounted save does not throw", async () => {
    const ctx = await mount();
    const gate = await startSave(ctx);
    await act(async () => screen.unmount());
    memfs.setFailDelete(true);
    await gate.finish(false);
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(photoFiles()).toHaveLength(1);
  });
});

describe("G. what a buyer never sees", () => {
  it("G1: no price, margin, stock or batch text in any state", async () => {
    await mount();
    const seen: string[] = [visibleText()];
    await takePhoto();
    seen.push(visibleText());
    await press("Choose item");
    await type("Search items", "tom");
    await screen.findByRole("button", { name: "Tomato Paste 400g, 400g tin" });
    seen.push(visibleText());
    await press("Tomato Paste 400g, 400g tin");
    await submit();
    seen.push(visibleText());
    await fill("3", "10.00");
    seen.push(visibleText());
    await submit();
    await screen.findByText(SAVED_TEXT);
    seen.push(visibleText());
    for (const text of seen) expect(text).not.toMatch(FORBIDDEN);
  });

  it("G2: the flow uses only items.search, items.get, recordMakola and newId", async () => {
    const boom = () => {
      throw new Error("not allowed");
    };
    let real!: DataLayer;
    const ctx = await mount({
      wrap: (layer) => {
        real = layer;
        return {
          connect: async () => undefined,
          clearLocalData: boom,
          watchPendingCount: (cb: (n: number) => void) => {
            cb(0);
            return () => undefined;
          },
          failedUploads: { watch: () => () => undefined },
          newId: () => real.newId(),
          items: {
            search: (...a: Parameters<DataLayer["items"]["search"]>) =>
              real.items.search(...a),
            get: (id: string) => real.items.get(id),
            findByBarcode: boom,
          },
          submissions: {
            recordMakola: (
              ...a: Parameters<DataLayer["submissions"]["recordMakola"]>
            ) => real.submissions.recordMakola(...a),
            record: boom,
          },
        } as unknown as DataLayerPort;
      },
    });
    await fullForm();
    await submit();
    await screen.findByText(SAVED_TEXT);
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(
      (ctx.env.service.getDataLayer() as unknown as Record<string, unknown>)
        .items,
    ).not.toHaveProperty("priceState");
  });
});

describe("H. offline and accessibility", () => {
  it("H1: a full flow with the auth client offline makes no network call", async () => {
    const globalFetch = jest.fn();
    const original = globalThis.fetch;
    globalThis.fetch = globalFetch as unknown as typeof fetch;
    try {
      const ctx = await mount({ offline: true });
      await fullForm();
      await submit();
      await screen.findByText(SAVED_TEXT);
      expect(globalFetch).not.toHaveBeenCalled();
      // The sync header says Offline here (#35); the screen itself must not.
      expect(visibleText().replace(/^Offline$/m, "")).not.toMatch(
        /offline|error/i,
      );
      expect(submissionRows(ctx.db)).toHaveLength(1);
      expect(queueRows(ctx.db)).toHaveLength(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("H2: nothing in the flow imports fetch, location, file system, secure store or the SDK", () => {
    const dir = join(__dirname, "makola");
    const files = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(dir, f));
    files.push(
      join(__dirname, "../../app/(app)/(buyer)/intake/makola/index.tsx"),
    );
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toMatch(/\bfetch\b/);
      for (const pkg of [
        "expo-location",
        "expo-file-system",
        "expo-secure-store",
        "@powersync/",
      ])
        expect(text).not.toContain(pkg);
    }
  });

  it("H3: touch targets, roles, labels, headings and the scroll view", async () => {
    await mount();
    await takePhoto();
    const check = () => {
      for (const b of screen.getAllByRole("button")) {
        expect(b.props.accessibilityLabel).toBeTruthy();
        expect(minHeightOf(b)).toBeGreaterThanOrEqual(48);
      }
    };
    check();
    expect(screen.getByRole("header", { name: "Makola" })).toBeTruthy();
    for (const label of ["Quantity", "Total paid (GHS)"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
      expect(minHeightOf(screen.getByLabelText(label))).toBeGreaterThanOrEqual(
        48,
      );
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(
      findHost(screen.toJSON(), "RCTScrollView")?.props
        ?.keyboardShouldPersistTaps,
    ).toBe("handled");
    await submit();
    for (const t of [
      "Choose the item",
      "Enter the quantity",
      "Enter the total paid",
    ])
      expect(screen.getByText(t).props.accessibilityRole).toBe("alert");
    await press("Choose item");
    check();
  });
});
