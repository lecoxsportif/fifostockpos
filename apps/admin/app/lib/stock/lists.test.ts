import { describe, expect, it } from "vitest";
import { ApiFail } from "../data/types";
import { alertsPath, parseAlerts, parseShopping, shoppingPath } from "./lists";
import { shoppingText } from "./share-text";

// The vectors of apps/mobile/src/admin/stock/lists.test.ts, copied so the two cannot drift.

const alert = (o: object = {}) => ({
  id: "a",
  name: "Rice",
  unit: "bag",
  total_stock: 3,
  reorder_threshold: 5,
  ...o,
});
const shop = (o: object = {}) => ({
  id: "a",
  name: "Rice",
  unit: "bag",
  total_stock: 4,
  target_stock: 10,
  quantity_needed: 6,
  ...o,
});

const kindOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ApiFail ? e.fail.kind : "other";
  }
  return "none";
};

describe("paths", () => {
  it("ask the views in name order with a 1000 page", () => {
    expect(alertsPath(0)).toBe(
      "admin_low_stock?select=id,name,unit,total_stock,reorder_threshold&order=name.asc,id.asc&limit=1000&offset=0",
    );
    expect(shoppingPath(1000)).toBe(
      "admin_shopping_list?select=id,name,unit,total_stock,target_stock,quantity_needed&order=name.asc,id.asc&limit=1000&offset=1000",
    );
  });
});

describe("parseAlerts and parseShopping", () => {
  it("parse valid rows and an empty array", () => {
    expect(parseAlerts("[]")).toEqual([]);
    expect(parseAlerts(JSON.stringify([alert()]))).toEqual([
      {
        id: "a",
        name: "Rice",
        unit: "bag",
        totalStock: 3,
        reorderThreshold: 5,
      },
    ]);
    expect(parseShopping(JSON.stringify([shop()]))[0]).toEqual({
      id: "a",
      name: "Rice",
      unit: "bag",
      totalStock: 4,
      targetStock: 10,
      quantityNeeded: 6,
    });
  });

  it.each([
    ["not json", "nope"],
    ["an object", "{}"],
    ["a null row", "[null]"],
    ["an id that is a number", JSON.stringify([alert({ id: 1 })])],
    ["a missing name", JSON.stringify([alert({ name: undefined })])],
    ["a decimal stock", JSON.stringify([alert({ total_stock: 1.5 })])],
    ["a negative stock", JSON.stringify([alert({ total_stock: -1 })])],
    ["a string quantity", JSON.stringify([alert({ reorder_threshold: "5" })])],
  ])("alerts: %s is bad_response", (_n, text) => {
    expect(kindOf(() => parseAlerts(text))).toBe("bad_response");
  });

  it.each([
    ["a decimal quantity", { quantity_needed: 2.5 }],
    ["a negative quantity", { quantity_needed: -1 }],
    ["a null target", { target_stock: null }],
  ])("shopping: %s is bad_response", (_n, o) => {
    expect(kindOf(() => parseShopping(JSON.stringify([shop(o)])))).toBe(
      "bad_response",
    );
  });

  it("one bad row among good ones rejects the whole answer", () => {
    expect(
      kindOf(() => parseShopping(JSON.stringify([shop(), shop({ id: 5 })]))),
    ).toBe("bad_response");
  });
});

describe("shoppingText", () => {
  const row = (name: string, unit: string, n: number) => ({
    id: name,
    name,
    unit,
    totalStock: 77,
    targetStock: 99,
    quantityNeeded: n,
  });
  const NOW = new Date("2026-11-18T23:59:59Z");

  it("is the title, a blank line and one line per item, without a trailing newline", () => {
    expect(
      shoppingText(
        [row("Rice 50kg", "50kg bag", 12), row("Sugar 1kg", "1kg bag", 4)],
        NOW,
      ),
    ).toBe(
      "Shopping list 2026-11-18\n\nRice 50kg (50kg bag): 12\nSugar 1kg (1kg bag): 4",
    );
  });

  it("uses the UTC date and plain integers", () => {
    expect(
      shoppingText(
        [row("Salt", "bag", 1234567)],
        new Date("2026-01-05T00:00:00Z"),
      ),
    ).toBe("Shopping list 2026-01-05\n\nSalt (bag): 1234567");
  });
});
