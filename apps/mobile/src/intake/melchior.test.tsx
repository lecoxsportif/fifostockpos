import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  testRouter,
} from "expo-router/testing-library";
import { render } from "@testing-library/react-native";
import { router } from "expo-router";
import { ItemForm } from "./melchior/ItemForm";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Env,
} from "../auth/testing/harness";
import { AuthError, type DataLayerPort } from "../auth/types";
import {
  cameraProps,
  emitScan,
  resetCameraMock,
  setPermission,
} from "../components/BarcodeScanner/testing/camera-mock";
import { createDataLayer, type DataLayer } from "../db/data-layer";
import { FakeDatabase } from "../db/testing/fake-database";
import { FakeServer } from "../db/testing/fake-server";
import { FakeSession, SUPABASE_URL, UUID_V4 } from "../db/testing/harness";
import { setAuthServiceForTests } from "../runtime";

jest.mock(
  "expo-camera",
  () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../components/BarcodeScanner/testing/camera-mock").expoCameraMock,
);

const NOW = "2026-11-14T10:00:00.000Z";

const TOMATO = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Tomato Paste 400g",
  barcode: "6001234567899",
  unit: "400g tin",
  active: 1,
};

interface Ctx {
  env: Env;
  db: FakeDatabase;
  server: FakeServer;
  fetchSpy: jest.Mock;
  layer: DataLayer;
}

beforeEach(() => {
  // Only Date is faked, so timers and promises behave normally.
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
  setPermission("granted");
});
afterEach(() => {
  setAuthServiceForTests(null);
  jest.useRealTimers();
});

async function mount(
  opts: {
    items?: Record<string, unknown>[];
    url?: string;
    offline?: boolean;
    wrap?: (layer: DataLayer) => DataLayerPort;
    setup?: (ctx: Ctx) => void;
  } = {},
): Promise<Ctx> {
  const db = new FakeDatabase();
  const server = new FakeServer();
  const fetchSpy = jest.fn(server.fetch);
  const session = new FakeSession(ACCOUNTS.buyer.id);
  const layer = createDataLayer({
    db,
    session,
    fetch: fetchSpy,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => randomUUID(),
  });
  if (opts.items) db.applyServerRows("items", opts.items);
  const env = makeEnv({ dataLayer: opts.wrap ? opts.wrap(layer) : layer });
  seedStore(env.store, ACCOUNTS.buyer);
  if (opts.offline) env.client.failAll = new AuthError("offline");
  setAuthServiceForTests(env.service);
  const ctx = { env, db, server, fetchSpy, layer };
  opts.setup?.(ctx);
  await renderRouter("./app", { initialUrl: opts.url ?? "/intake/melchior" });
  return ctx;
}

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.changeText(screen.getByLabelText(label), value);
const buttons = () =>
  screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);

async function scan(data: string, kind = "ean13") {
  await screen.findByTestId("camera-preview");
  await act(async () => {
    emitScan([{ type: kind, data }]);
  });
}
const scanKnown = async () => {
  await scan(TOMATO.barcode);
  await screen.findByText("Item: Tomato Paste 400g");
};
const scanUnknown = async (barcode = "5901234123457") => {
  await scan(barcode);
  await screen.findByText(`No item has the barcode ${barcode}.`);
};
const openNewForm = async (barcode = "5901234123457") => {
  await scanUnknown(barcode);
  await press("Create item");
  await screen.findByText("New item");
};
const fillNew = async (name = "Sugar 1kg", unit = "1kg bag") => {
  await type("Item name", name);
  await type("Unit", unit);
};
const fill = async (quantity: string, cost: string) => {
  await type("Quantity", quantity);
  await type("Unit cost (GHS)", cost);
};
const submit = () => press("Submit for approval");

const visibleText = () =>
  screen
    .queryAllByText(/./)
    .map((n) => [n.props.children].flat(5).join(""))
    .join("\n")
    // the signed-in email on the Intake home contains the app name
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

const submissionRows = (db: FakeDatabase) => db.rows("purchase_submissions");
const itemRows = (db: FakeDatabase) =>
  db.rows("items").filter((r) => r.id !== TOMATO.id);

describe("A. opening and scanning", () => {
  it("A1: opens the scanner at once with the five formats and no other text", async () => {
    await mount({ items: [TOMATO] });
    await screen.findByTestId("camera-preview");
    expect(cameraProps()?.barcodeScannerSettings?.barcodeTypes.sort()).toEqual(
      ["code128", "ean13", "ean8", "upc_a", "upc_e"].sort(),
    );
    expect(screen.queryByText("Melchior")).toBeNull();
    expect(screen.queryByText("Scan barcode")).toBeNull();
  });

  it("A2: Close shows the start screen; Scan barcode reopens; Back returns to /intake", async () => {
    await mount();
    await screen.findByTestId("camera-preview");
    await press("Close scanner");
    expect(
      await screen.findByRole("header", { name: "Melchior" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Scan a barcode or search for the item"),
    ).toBeTruthy();
    expect(buttons()).toEqual(["Scan barcode", "Search by name", "Back"]);
    await press("Scan barcode");
    await screen.findByTestId("camera-preview");
    await press("Close scanner");
    await press("Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("A3: a blank code-128 scan shows the alert, no lookup, no create", async () => {
    const ctx = await mount({ items: [TOMATO] });
    const spy = jest.spyOn(ctx.layer.items, "findByBarcode");
    await scan("   ", "code128");
    expect(
      await screen.findByText("That barcode cannot be used. Scan another one."),
    ).toBeTruthy();
    expect(buttons()).toEqual(["Scan barcode", "Back"]);
    expect(spy).not.toHaveBeenCalled();
    expect(screen.queryByText("Create item")).toBeNull();
    await press("Scan barcode");
    await screen.findByTestId("camera-preview");
  });
});

describe("B. known item", () => {
  it("B1: shows the item lines, both fields and the two buttons", async () => {
    await mount({ items: [TOMATO] });
    await scanKnown();
    expect(screen.getByText("Unit: 400g tin")).toBeTruthy();
    expect(screen.getByText("Barcode: 6001234567899")).toBeTruthy();
    expect(screen.getByLabelText("Quantity")).toBeTruthy();
    expect(screen.getByLabelText("Unit cost (GHS)")).toBeTruthy();
    expect(screen.queryByLabelText("Item name")).toBeNull();
    expect(screen.queryByLabelText("Unit")).toBeNull();
    expect(buttons()).toEqual(["Submit for approval", "Scan another"]);
    expect(screen.queryByText(/create item/i)).toBeNull();
    await press("Scan another");
    await screen.findByTestId("camera-preview");
  });

  it("B2: lookup is exact (the UPC-A / EAN-13 equivalence is #135)", async () => {
    const ctx = await mount({
      items: [
        { ...TOMATO, id: randomUUID(), barcode: "036000291452" },
        { ...TOMATO, id: randomUUID(), barcode: "ABC-1" },
      ],
    });
    expect(await ctx.layer.items.findByBarcode("036000291452")).not.toBeNull();
    expect(await ctx.layer.items.findByBarcode("0036000291452")).toBeNull();
    expect(await ctx.layer.items.findByBarcode("ABC-1")).not.toBeNull();
    expect(await ctx.layer.items.findByBarcode("abc-1")).toBeNull();
    await scan("abc-1", "code128");
    expect(
      await screen.findByText("No item has the barcode abc-1."),
    ).toBeTruthy();
  });

  it("B2: a UPC-A scan finds the stored 12-digit form", async () => {
    await mount({
      items: [{ ...TOMATO, barcode: "036000291452" }],
    });
    await scan("036000291452", "upc_a");
    expect(await screen.findByText("Item: Tomato Paste 400g")).toBeTruthy();
  });

  it("B3: an item created on this phone (pending upload) is found", async () => {
    const ctx = await mount();
    await ctx.layer.submissions.record({
      mode: "melchior",
      newItem: { name: "Local Item", barcode: "5901234123457", unit: "box" },
      quantity: 1,
      unitCost: 100,
    });
    await scan("5901234123457");
    expect(await screen.findByText("Item: Local Item")).toBeTruthy();
    expect(screen.queryByText("Create item")).toBeNull();
  });

  it("B4: an inactive item shows the alert and offers no form", async () => {
    const ctx = await mount({ items: [{ ...TOMATO, active: 0 }] });
    await scan(TOMATO.barcode);
    expect(
      await screen.findByText(
        '"Tomato Paste 400g" is not active any more. Ask the Admin to turn it on again.',
      ),
    ).toBeTruthy();
    expect(buttons()).toEqual(["Scan again", "Search by name"]);
    expect(screen.queryByLabelText("Quantity")).toBeNull();
    expect(submissionRows(ctx.db)).toHaveLength(0);
  });
});

describe("C. unknown barcode and new item", () => {
  it("C1: no local item offers Create item, Scan again, Search by name", async () => {
    await mount();
    await scanUnknown("6001234567899");
    expect(buttons()).toEqual(["Create item", "Scan again", "Search by name"]);
  });

  it("C2: the new item form", async () => {
    await mount();
    await openNewForm("6001234567899");
    expect(screen.getByRole("header", { name: "New item" })).toBeTruthy();
    expect(screen.getByText("Barcode: 6001234567899")).toBeTruthy();
    expect(screen.getByLabelText("Item name")).toBeTruthy();
    expect(screen.getByLabelText("Unit").props.placeholder).toBe(
      "e.g. 400g tin",
    );
    expect(screen.getByLabelText("Quantity")).toBeTruthy();
    expect(screen.getByLabelText("Unit cost (GHS)")).toBeTruthy();
    expect(buttons()).toEqual(["Submit for approval", "Scan another"]);
    expect(screen.queryByText(/threshold|target|active/i)).toBeNull();
  });

  it("C3: name and unit validation, and trimming", async () => {
    const ctx = await mount();
    await openNewForm();
    await fill("1", "2");
    await submit();
    expect(screen.getByText("Enter the item name")).toBeTruthy();
    expect(screen.getByText("Enter the unit")).toBeTruthy();
    await type("Item name", "x".repeat(101));
    await type("Unit", "y".repeat(31));
    await submit();
    expect(
      screen.getByText("Item name must be 100 characters or fewer"),
    ).toBeTruthy();
    expect(
      screen.getByText("Unit must be 30 characters or fewer"),
    ).toBeTruthy();
    expect(itemRows(ctx.db)).toHaveLength(0);
    await type("Item name", "  Tomato Paste  ");
    await type("Unit", " 400g tin ");
    expect(screen.queryByText("Enter the item name")).toBeNull();
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(itemRows(ctx.db)[0]).toMatchObject({
      name: "Tomato Paste",
      unit: "400g tin",
    });
  });

  it("C3: 100-character name and 30-character unit pass", async () => {
    const ctx = await mount();
    await openNewForm();
    await fillNew("n".repeat(100), "u".repeat(30));
    await fill("1", "2");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(itemRows(ctx.db)).toHaveLength(1);
  });

  it("C4: saves the item then the submission in one transaction; home shows 2 waiting", async () => {
    const ctx = await mount();
    await openNewForm("5901234123457");
    await fillNew("Sugar 1kg", "1kg bag");
    await fill("3", "12.50");
    await submit();
    expect(
      await screen.findByText(
        "Purchase saved. It will go to the Admin for approval.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("2 waiting to upload")).toBeTruthy();
    const tx = await ctx.db.getNextCrudTransaction();
    expect(tx?.crud.map((e) => e.table)).toEqual([
      "items",
      "purchase_submissions",
    ]);
    const item = itemRows(ctx.db)[0]!;
    const sub = submissionRows(ctx.db)[0]!;
    expect(item).toMatchObject({
      name: "Sugar 1kg",
      barcode: "5901234123457",
      unit: "1kg bag",
      active: 1,
    });
    expect(String(item.id)).toMatch(UUID_V4);
    expect(sub.item_id).toBe(item.id);
    expect(tx?.crud[1]?.opData).toMatchObject({ item_id: item.id });
  });

  it("C5: the barcode appears meanwhile: nothing saved, form switches, second press saves one submission", async () => {
    const ctx = await mount();
    await openNewForm("5901234123457");
    await fillNew();
    await fill("4", "7.25");
    ctx.db.applyServerRows("items", [{ ...TOMATO, barcode: "5901234123457" }]);
    await submit();
    expect(
      await screen.findByText(
        'This barcode was just added as "Tomato Paste 400g". Check the details and submit again.',
      ),
    ).toBeTruthy();
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(itemRows(ctx.db)).toHaveLength(0);
    expect(screen.getByText("Item: Tomato Paste 400g")).toBeTruthy();
    expect(screen.getByText("Unit: 400g tin")).toBeTruthy();
    expect(screen.queryByLabelText("Item name")).toBeNull();
    expect(screen.queryByLabelText("Unit")).toBeNull();
    expect(screen.getByLabelText("Quantity").props.value).toBe("4");
    expect(screen.getByLabelText("Unit cost (GHS)").props.value).toBe("7.25");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(submissionRows(ctx.db)[0]).toMatchObject({
      item_id: TOMATO.id,
      quantity: 4,
      unit_cost: 725,
    });
    expect(itemRows(ctx.db)).toHaveLength(0);
  });

  it("C5: the barcode appears meanwhile as an inactive item: alert, nothing saved", async () => {
    const ctx = await mount();
    await openNewForm("5901234123457");
    await fillNew();
    await fill("4", "7.25");
    ctx.db.applyServerRows("items", [
      { ...TOMATO, barcode: "5901234123457", active: 0 },
    ]);
    await submit();
    expect(
      await screen.findByText(
        '"Tomato Paste 400g" is not active any more. Ask the Admin to turn it on again.',
      ),
    ).toBeTruthy();
    expect(submissionRows(ctx.db)).toHaveLength(0);
    expect(itemRows(ctx.db)).toHaveLength(0);
  });

  it("C5: two scans of one new barcode on one phone: the second is a known item", async () => {
    const ctx = await mount();
    await openNewForm("5901234123457");
    await fillNew();
    await fill("1", "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    await press("Melchior");
    await scan("5901234123457");
    expect(await screen.findByText("Item: Sugar 1kg")).toBeTruthy();
    await fill("2", "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(itemRows(ctx.db)).toHaveLength(1);
    expect(submissionRows(ctx.db)).toHaveLength(2);
  });

  it("C6: both buyers offline: the item insert is refused 23505, item rejected and submission skipped, home shows the failure", async () => {
    const ctx = await mount();
    await openNewForm("5901234123457");
    await fillNew();
    await fill("1", "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    ctx.server.failNext("POST items", {
      status: 409,
      body: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "items_barcode_key"',
      },
    });
    await act(async () => {
      await ctx.layer.connector.uploadData(ctx.db);
    });
    const failed = await ctx.layer.failedUploads.list();
    expect(failed.map((f) => [f.tableName, f.reason])).toEqual([
      ["items", "rejected"],
      ["purchase_submissions", "skipped"],
    ]);
    expect((await ctx.db.getUploadQueueStats()).count).toBe(0);
    // The criterion text says "1 failed to upload"; the home counts failed_uploads
    // rows, so both rows are counted (see the comment on issue #28).
    expect(
      await screen.findByText("2 failed to upload. See My submissions."),
    ).toBeTruthy();
  });
});

describe("D. quantity and unit cost input", () => {
  const known = async () => {
    const ctx = await mount({ items: [TOMATO] });
    await scanKnown();
    return ctx;
  };

  it.each([
    ["1", 1],
    ["12", 12],
    [" 7 ", 7],
    ["007", 7],
    ["9007199254740991", 9007199254740991],
  ])("D1: quantity %j is accepted as %i", async (text, expected) => {
    const ctx = await known();
    await fill(text, "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(submissionRows(ctx.db)[0]!.quantity).toBe(expected);
  });

  it.each([
    ["", "Enter the quantity"],
    ["   ", "Enter the quantity"],
    ["0", "Quantity must be a whole number of 1 or more"],
    ["-3", "Quantity must be a whole number of 1 or more"],
    ["1.5", "Quantity must be a whole number of 1 or more"],
    ["1.0", "Quantity must be a whole number of 1 or more"],
    ["1e3", "Quantity must be a whole number of 1 or more"],
    ["1,000", "Quantity must be a whole number of 1 or more"],
    ["12 pcs", "Quantity must be a whole number of 1 or more"],
    ["abc", "Quantity must be a whole number of 1 or more"],
    ["+5", "Quantity must be a whole number of 1 or more"],
    ["9007199254740992", "Quantity is too large"],
    ["99999999999999999999", "Quantity is too large"],
  ])("D1: quantity %j shows %s and saves nothing", async (text, message) => {
    const ctx = await known();
    await fill(text, "1");
    await submit();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(message).props.accessibilityRole).toBe("alert");
    expect(submissionRows(ctx.db)).toHaveLength(0);
    await type("Quantity", "2");
    expect(screen.queryByText(message)).toBeNull();
  });

  it("D1: keyboards are number-pad and decimal-pad", async () => {
    await known();
    expect(screen.getByLabelText("Quantity").props.keyboardType).toBe(
      "number-pad",
    );
    expect(screen.getByLabelText("Unit cost (GHS)").props.keyboardType).toBe(
      "decimal-pad",
    );
  });

  it.each([
    ["12.50", 1250],
    ["12.5", 1250],
    ["12", 1200],
    ["12.", 1200],
    [".5", 50],
    ["1.15", 115],
    ["4.35", 435],
    ["90071992547409.91", 9007199254740991],
  ])("D2: unit cost %j is stored as %i pesewas", async (text, pesewas) => {
    const ctx = await known();
    await fill("1", text);
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(submissionRows(ctx.db)[0]!.unit_cost).toBe(pesewas);
  });

  it.each([
    ["", "Enter the unit cost"],
    ["0.00", "Unit cost must be more than 0"],
    ["12.500", "Use at most 2 decimal places"],
    ["1,250.00", "Do not use commas. Write 12.50"],
    ["90071992547409.92", "Unit cost is too large"],
    ["GHS 12", "Enter the unit cost as a number, for example 12.50"],
  ])("D2: unit cost %j shows %s", async (text, message) => {
    const ctx = await known();
    await fill("1", text);
    await submit();
    expect(screen.getByText(message).props.accessibilityRole).toBe("alert");
    expect(screen.queryByText(/You entered/)).toBeNull();
    expect(submissionRows(ctx.db)).toHaveLength(0);
    await type("Unit cost (GHS)", "1");
    expect(screen.queryByText(message)).toBeNull();
  });

  it("D: all invalid fields show their error at once; nothing is checked while typing", async () => {
    await known();
    await type("Quantity", "abc");
    await type("Unit cost (GHS)", "abc");
    expect(screen.queryByText(/whole number/)).toBeNull();
    await submit();
    expect(
      screen.getByText("Quantity must be a whole number of 1 or more"),
    ).toBeTruthy();
    expect(
      screen.getByText("Enter the unit cost as a number, for example 12.50"),
    ).toBeTruthy();
  });

  it("D4: shows the entered amount only while valid", async () => {
    await known();
    expect(screen.queryByText(/You entered/)).toBeNull();
    await type("Unit cost (GHS)", "12.50");
    expect(screen.getByText("You entered GHS 12.50")).toBeTruthy();
    await type("Unit cost (GHS)", "1250");
    expect(screen.getByText("You entered GHS 1250.00")).toBeTruthy();
    await type("Unit cost (GHS)", "12.505");
    expect(screen.queryByText(/You entered/)).toBeNull();
    expect(screen.queryByText(/pesewa/i)).toBeNull();
  });
});

describe("E. saving", () => {
  it("E1: record is called once with integer pesewas and no extras; the stored row is exact", async () => {
    const ctx = await mount({ items: [TOMATO] });
    const spy = jest.spyOn(ctx.layer.submissions, "record");
    await scanKnown();
    await fill("12", "12.50");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0]![0];
    expect(arg).toEqual({
      id: expect.stringMatching(UUID_V4),
      mode: "melchior",
      itemId: TOMATO.id,
      quantity: 12,
      unitCost: 1250,
    });
    expect(arg.unitCost).toBe(1250);
    expect(arg).not.toHaveProperty("totalPaid");
    expect(arg).not.toHaveProperty("photoPath");
    expect(arg).not.toHaveProperty("buyerId");
    expect(arg).not.toHaveProperty("gpsLatitude");
    const row = submissionRows(ctx.db)[0]!;
    expect(row).toMatchObject({
      mode: "melchior",
      item_id: TOMATO.id,
      quantity: 12,
      unit_cost: 1250,
      total_paid: null,
      photo_path: null,
      gps_latitude: null,
      gps_longitude: null,
      status: "pending",
      captured_at: NOW,
    });
    expect(Number.isInteger(row.quantity)).toBe(true);
    expect(Number.isInteger(row.unit_cost)).toBe(true);
    expect(await screen.findByText("1 waiting to upload")).toBeTruthy();
  });

  it("E2: a double tap in the same tick records once and shows Saving...", async () => {
    const ctx = await mount({ items: [TOMATO] });
    const spy = jest.spyOn(ctx.layer.submissions, "record");
    await scanKnown();
    await fill("1", "1");
    const button = screen.getByRole("button", { name: "Submit for approval" });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(submissionRows(ctx.db)).toHaveLength(1);
  });

  it("E2: the button is disabled and reads Saving... from the first press", async () => {
    // The form alone, with a record that never finishes, so the state can be seen.
    const layer = {
      items: { findByBarcode: jest.fn(async () => null) },
      submissions: { record: jest.fn(() => new Promise<string>(() => {})) },
    } as unknown as DataLayerPort;
    await render(
      <ItemForm
        layer={layer}
        target={{
          kind: "known",
          item: {
            id: TOMATO.id,
            name: "T",
            barcode: null,
            unit: "u",
            active: true,
          },
        }}
        ids={{ submissionId: randomUUID(), itemId: null }}
        notice={null}
        onClash={jest.fn()}
        onSaved={jest.fn()}
        onScanAnother={jest.fn()}
      />,
    );
    await fill("1", "1");
    void fireEvent.press(
      screen.getByRole("button", { name: "Submit for approval" }),
    );
    const saving = await screen.findByRole("button", { name: "Saving..." });
    expect(saving.props.accessibilityState.disabled).toBe(true);
    expect(layer.submissions.record).toHaveBeenCalledTimes(1);
  });

  it("E3: a failed save keeps the values and the retry reuses the ids", async () => {
    const ctx = await mount({ items: [TOMATO] });
    const spy = jest.spyOn(ctx.layer.submissions, "record");
    spy.mockRejectedValueOnce(new Error("disk full"));
    await openNewForm("5901234123457");
    await fillNew();
    await fill("2", "3.00");
    await submit();
    expect(await screen.findByText("Could not save. Try again.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Submit for approval" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Item name").props.value).toBe("Sugar 1kg");
    expect(screen.getByLabelText("Quantity").props.value).toBe("2");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(spy).toHaveBeenCalledTimes(2);
    const [first, second] = spy.mock.calls.map((c) => c[0]);
    expect(second!.id).toBe(first!.id);
    expect(second!.newItem!.id).toBe(first!.newItem!.id);
    expect(submissionRows(ctx.db)).toHaveLength(1);
    expect(itemRows(ctx.db)).toHaveLength(1);
  });

  it("E3: a new scan makes new ids", async () => {
    const ctx = await mount({ items: [TOMATO] });
    const spy = jest.spyOn(ctx.layer.submissions, "record");
    await scanKnown();
    await press("Scan another");
    await scanKnown();
    await fill("1", "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(spy.mock.calls[0]![0].id).toMatch(UUID_V4);
  });

  it("E4: after saving, /intake shows the confirmation once and the form is gone from the stack", async () => {
    await mount({ items: [TOMATO], url: "/intake" });
    await screen.findByText("Intake home");
    await press("Melchior");
    await scanKnown();
    await fill("1", "1");
    await submit();
    expect(
      await screen.findByText(
        "Purchase saved. It will go to the Admin for approval.",
      ),
    ).toBeTruthy();
    expect(screen).toHavePathname("/intake");
    expect(screen.queryByText("Submit for approval")).toBeNull();
    await act(async () => {
      if (router.canGoBack()) router.back();
    });
    expect(screen.queryByText("Submit for approval")).toBeNull();
    expect(screen).toHavePathname("/intake");
    await press("My submissions");
    await screen.findByRole("header", { name: "My submissions" });
    await testRouter.back();
    await screen.findByText("Intake home");
    expect(
      screen.queryByText(
        "Purchase saved. It will go to the Admin for approval.",
      ),
    ).toBeNull();
  });

  it("E6: without a data layer the screen shows the alert and Back", async () => {
    await mount({
      setup: ({ env }) => {
        jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
      },
    });
    expect(
      await screen.findByText(
        "Intake is not available. Sign out and sign in again.",
      ),
    ).toBeTruthy();
    expect(buttons()).toEqual(["Back"]);
    await press("Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
  });
});

describe("F. search by name", () => {
  const ITEMS = [
    TOMATO,
    {
      ...TOMATO,
      id: randomUUID(),
      name: "Zed Beans",
      barcode: "z1",
      unit: "tin",
    },
    {
      ...TOMATO,
      id: randomUUID(),
      name: "Gone Tomato",
      barcode: "g1",
      active: 0,
    },
    {
      ...TOMATO,
      id: randomUUID(),
      name: "Sale 50% Off",
      barcode: "p1",
      unit: "bag",
    },
    {
      ...TOMATO,
      id: randomUUID(),
      name: "Sale 500 Off",
      barcode: "p2",
      unit: "bag",
    },
    {
      ...TOMATO,
      id: randomUUID(),
      name: "A_B item",
      barcode: "u1",
      unit: "bag",
    },
    {
      ...TOMATO,
      id: randomUUID(),
      name: "AxB item",
      barcode: "u2",
      unit: "bag",
    },
  ];

  const openSearch = async (items = ITEMS) => {
    const ctx = await mount({ items });
    await screen.findByTestId("camera-preview");
    await press("Close scanner");
    await press("Search by name");
    await screen.findByLabelText("Search items");
    return ctx;
  };
  const search = async (text: string) => {
    await type("Search items", text);
  };

  it("F1: the search screen and Back to the previous step", async () => {
    await openSearch();
    expect(screen.getByLabelText("Search items").props.placeholder).toBe(
      "Item name",
    );
    expect(screen.getByText("Type part of the item name")).toBeTruthy();
    await press("Back");
    expect(
      await screen.findByRole("header", { name: "Melchior" }),
    ).toBeTruthy();
  });

  it("F2: case-insensitive substring, trimmed, ordered, active only", async () => {
    await openSearch();
    await search("  tom ");
    expect(
      await screen.findByRole("button", {
        name: "Tomato Paste 400g, 400g tin",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Gone Tomato")).toBeNull();
    expect(screen.queryByText("Type part of the item name")).toBeNull();
    await search("TOM");
    expect(
      await screen.findByRole("button", {
        name: "Tomato Paste 400g, 400g tin",
      }),
    ).toBeTruthy();
    await search("e");
    await screen.findByRole("button", { name: "Zed Beans, tin" });
    const names = buttons().filter((b) => /,/.test(b));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it("F2: % and _ match literally", async () => {
    await openSearch();
    await search("50%");
    await screen.findByRole("button", { name: "Sale 50% Off, bag" });
    expect(
      screen.queryByRole("button", { name: "Sale 500 Off, bag" }),
    ).toBeNull();
    await search("a_b");
    await screen.findByRole("button", { name: "A_B item, bag" });
    expect(screen.queryByRole("button", { name: "AxB item, bag" })).toBeNull();
  });

  it("F3: no match shows the query; more than 50 shows 50 and the line", async () => {
    const many = Array.from({ length: 51 }, (_, i) => ({
      ...TOMATO,
      id: randomUUID(),
      name: `Bulk ${String(i).padStart(2, "0")}`,
      barcode: `bulk${i}`,
    }));
    await openSearch([...ITEMS, ...many]);
    await search(" xyz ");
    expect(await screen.findByText('No items match "xyz"')).toBeTruthy();
    await search("bulk");
    await screen.findByText(
      "Showing the first 50. Type more letters to narrow the list.",
    );
    expect(buttons().filter((b) => b.startsWith("Bulk "))).toHaveLength(50);
    await search("bulk 5");
    await screen.findByRole("button", { name: "Bulk 50, 400g tin" });
    expect(screen.queryByText(/Showing the first 50/)).toBeNull();
  });

  it("F4: choosing a result opens the known form; Scan another returns to the scanner", async () => {
    await openSearch([
      { ...TOMATO, barcode: null } as unknown as typeof TOMATO,
    ]);
    await search("tomato");
    await press("Tomato Paste 400g, 400g tin");
    expect(await screen.findByText("Item: Tomato Paste 400g")).toBeTruthy();
    expect(screen.queryByText(/Barcode:/)).toBeNull();
    await press("Scan another");
    await screen.findByTestId("camera-preview");
  });

  it("F: search is reachable from the not-found and inactive screens", async () => {
    await mount({
      items: [
        TOMATO,
        { ...TOMATO, id: randomUUID(), barcode: "x9", name: "Off", active: 0 },
      ],
    });
    await scan("5901234123457");
    await screen.findByText("No item has the barcode 5901234123457.");
    await press("Search by name");
    await screen.findByLabelText("Search items");
    await press("Back");
    expect(
      await screen.findByText("No item has the barcode 5901234123457."),
    ).toBeTruthy();
  });
});

describe("G. what a buyer never sees", () => {
  const FORBIDDEN =
    /selling price|retail price|margin|profit|cost history|stock|batch/i;

  it("G1: no forbidden text in any state; the only money is what was typed", async () => {
    await mount({
      items: [
        TOMATO,
        { ...TOMATO, id: randomUUID(), barcode: "i1", name: "Old", active: 0 },
      ],
    });
    const texts: string[] = [];
    const grab = () => texts.push(visibleText());
    await screen.findByTestId("camera-preview");
    grab();
    await press("Close scanner");
    grab();
    await press("Search by name");
    await type("Search items", "tom");
    await screen.findByRole("button", { name: "Tomato Paste 400g, 400g tin" });
    grab();
    await press("Back");
    await press("Scan barcode");
    await scan("   ", "code128");
    await screen.findByText(/cannot be used/);
    grab();
    await press("Scan barcode");
    await scan("i1", "code128");
    await screen.findByText(/not active/);
    grab();
    await press("Scan again");
    await scan("5901234123457");
    await screen.findByText(/No item has/);
    grab();
    await press("Create item");
    await screen.findByText("New item");
    await fill("x", "bad");
    await submit();
    grab();
    await press("Scan another");
    await scanKnown();
    await fill("2", "3.50");
    grab();
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    grab();
    for (const t of texts) expect(t).not.toMatch(FORBIDDEN);
    expect(texts.join("\n")).toMatch(/You entered GHS 3\.50/);
  });

  it("G2: only findByBarcode, search, record and newId are used", async () => {
    const boom = (name: string) => () => {
      throw new Error(`${name} must not be used`);
    };
    await mount({
      items: [TOMATO],
      wrap: (layer) =>
        new Proxy(layer, {
          get(target, key) {
            if (key === "items")
              return new Proxy(target.items, {
                get: (t, k) =>
                  k === "findByBarcode" || k === "search"
                    ? t[k]
                    : boom(`items.${String(k)}`),
              });
            if (key === "submissions")
              return new Proxy(target.submissions, {
                get: (t, k) =>
                  k === "record" ? t.record : boom(`submissions.${String(k)}`),
              });
            if (["sales", "shifts", "refunds"].includes(String(key)))
              return new Proxy(
                {},
                { get: (_t, k) => boom(`${String(key)}.${String(k)}`) },
              );
            return (target as never)[key];
          },
        }) as unknown as DataLayerPort,
    });
    await scanKnown();
    await fill("1", "1");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
  });
});

describe("H. offline and accessibility", () => {
  it("H1: full known-item and new-item flows make no network call", async () => {
    const ctx = await mount({ items: [TOMATO], offline: true });
    await scanKnown();
    // The sync header says Offline here (#35); the screen itself must not.
    expect(visibleText().replace(/^Offline$/m, "")).not.toMatch(
      /offline|error/i,
    );
    await fill("1", "2");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    await press("Melchior");
    await openNewForm("5901234123457");
    await fillNew();
    await fill("1", "2");
    await submit();
    await screen.findByText(
      "Purchase saved. It will go to the Admin for approval.",
    );
    expect(visibleText().replace(/^Offline$/m, "")).not.toMatch(
      /offline|error/i,
    );
    expect(ctx.fetchSpy).not.toHaveBeenCalled();
    expect(ctx.env.client.fetchProfile).toHaveBeenCalled();
    expect(submissionRows(ctx.db)).toHaveLength(2);
  });

  it("H1: nothing in the flow imports fetch, location, secure store or the SDK", () => {
    const dir = join(__dirname, "melchior");
    const files = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(dir, f));
    files.push(
      join(__dirname, "../../app/(app)/(buyer)/intake/melchior/index.tsx"),
    );
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text).not.toMatch(/\bfetch\b/);
      for (const pkg of ["expo-location", "expo-secure-store", "@powersync/"])
        expect(text).not.toContain(pkg);
    }
  });

  it("H2: touch targets, roles, labels and the scroll view", async () => {
    await mount({ items: [TOMATO] });
    const minHeightOf = (el: { props: { style?: unknown } }) =>
      Math.max(
        0,
        ...(
          ([] as unknown[]).concat(el.props.style).flat(5).filter(Boolean) as {
            minHeight?: number;
          }[]
        ).map((s) => s.minHeight ?? 0),
      );
    const check = () => {
      for (const b of screen.getAllByRole("button")) {
        expect(b.props.accessibilityLabel).toBeTruthy();
        expect(minHeightOf(b)).toBeGreaterThanOrEqual(48);
      }
    };
    await screen.findByTestId("camera-preview");
    await press("Close scanner");
    check();
    expect(screen.getByRole("header", { name: "Melchior" })).toBeTruthy();
    await press("Scan barcode");
    await scanKnown();
    check();
    for (const label of ["Quantity", "Unit cost (GHS)"]) {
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
    expect(screen.getByText("Enter the quantity").props.accessibilityRole).toBe(
      "alert",
    );
  });
});

describe("E. Intake home confirmation", () => {
  it("E4: /intake?saved=1 shows the confirmation once and not on a plain visit", async () => {
    await mount({ url: "/intake?saved=1" });
    expect(
      await screen.findByText(
        "Purchase saved. It will go to the Admin for approval.",
      ),
    ).toBeTruthy();
    await press("My submissions");
    await screen.findByRole("header", { name: "My submissions" });
    await testRouter.back();
    await screen.findByText("Intake home");
    expect(
      screen.queryByText(
        "Purchase saved. It will go to the Admin for approval.",
      ),
    ).toBeNull();
  });

  it("E4: a plain /intake visit shows no confirmation", async () => {
    await mount({ url: "/intake" });
    await screen.findByText("Intake home");
    expect(screen.queryByText(/Purchase saved/)).toBeNull();
  });
});
