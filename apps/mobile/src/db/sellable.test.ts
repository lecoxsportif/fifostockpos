import type { SellableItem } from "./index";
import type { LocalDatabase, Row } from "./types";
import { FakeDatabase } from "./testing/fake-database";
import { USER_B, makeHarness, settle } from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;
type WatchHandler = Parameters<LocalDatabase["watch"]>[2];

const item = (
  id: string,
  name: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  name,
  barcode: null,
  unit: "each",
  active: 1,
  ...over,
});
const price = (
  id: string,
  current_price: unknown,
  stock_state: unknown = "ok",
) => ({
  id,
  current_price,
  stock_state,
});

function watch(h: Harness, search = "") {
  const calls: SellableItem[][] = [];
  const stop = h.layer.sellable.watch(search, (rows) => calls.push(rows));
  return { calls, stop, last: () => calls[calls.length - 1]! };
}

async function names(h: Harness, search = ""): Promise<string[]> {
  const w = watch(h, search);
  await settle();
  w.stop();
  return w.last().map((r) => r.name);
}

async function one(h: Harness, id: string): Promise<SellableItem> {
  const w = watch(h);
  await settle();
  w.stop();
  return w.last().find((r) => r.id === id)!;
}

/** Records every SQL string passed to watch and getAll. */
class SpyDatabase extends FakeDatabase {
  sqls: string[] = [];
  params: unknown[][] = [];
  watchCalls = 0;
  getAllCalls = 0;
  override watch(
    sql: string,
    params: unknown[],
    handler: WatchHandler,
    options?: Parameters<LocalDatabase["watch"]>[3],
  ): void {
    this.watchCalls++;
    this.sqls.push(sql);
    this.params.push(params);
    super.watch(sql, params, handler, options);
  }
  override async getAll<T extends Row = Row>(sql: string, params?: unknown[]) {
    this.getAllCalls++;
    this.sqls.push(sql);
    this.params.push(params ?? []);
    return super.getAll<T>(sql, params);
  }
}

/** A database whose `watch` / `getAll` are replaced; everything else is the fake's. */
function withOverrides(over: Partial<LocalDatabase>): FakeDatabase {
  const db = new FakeDatabase();
  return Object.assign(Object.create(db) as FakeDatabase, over);
}

describe("sellable: SQL and row shape", () => {
  it("selects exactly the named columns, with parameters only, from two tables", async () => {
    const db = new SpyDatabase();
    const h = makeHarness({ db });
    db.applyServerRows("items", [item("a", "Milk", { barcode: "12%" })]);
    const w = watch(h, "mi'lk; DROP TABLE items");
    await settle();
    w.stop();
    await h.layer.sellable.findByBarcode("x' OR '1'='1");
    expect(db.sqls).toHaveLength(2);
    for (const sql of db.sqls) {
      const cols = /^SELECT (.*?) FROM /s.exec(sql.replace(/\s+/g, " "))![1];
      expect(cols).toBe(
        "i.id, i.name, i.barcode, i.unit, p.current_price, p.stock_state",
      );
      expect(sql).not.toContain("*");
      expect(sql).not.toMatch(
        /cost|quantity|batch|threshold|target|margin|profit/i,
      );
      expect(sql).not.toContain(";");
      expect(sql).not.toContain("DROP");
      expect(sql).not.toContain("OR '1'");
      const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/gi)].map(
        (m) => m[1],
      );
      expect(tables).toEqual(["items", "item_price_state"]);
    }
    expect(db.params[0]).toEqual(["%mi'lk; DROP TABLE items%"]);
    expect(db.params[1]).toEqual(["x' OR '1'='1"]);
  });

  it("has the same keys on every kind of row, always present", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [
      item("ok", "A", { barcode: "1" }),
      item("low", "B"),
      item("out", "C"),
      item("nullprice", "D"),
      item("noprice", "E"),
    ]);
    h.db.applyServerRows("item_price_state", [
      price("ok", "100"),
      price("low", 50, "low"),
      price("out", 0, "out"),
      price("nullprice", null),
    ]);
    const w = watch(h);
    await settle();
    expect(w.last()).toHaveLength(5);
    const keys = [
      "barcode",
      "currentPrice",
      "id",
      "name",
      "stockState",
      "unit",
    ];
    for (const row of w.last()) {
      expect(Object.keys(row).sort()).toEqual(keys);
    }
    w.stop();
    const found = await h.layer.sellable.findByBarcode("1");
    expect(Object.keys(found!).sort()).toEqual(keys);
  });
});

describe("sellable: price and state mapping", () => {
  it("a missing price row is null / out", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "A")]);
    expect(await one(h, "a")).toMatchObject({
      currentPrice: null,
      stockState: "out",
    });
  });

  it.each([
    ["ok", "ok"],
    ["low", "low"],
    ["out", "out"],
    [null, "out"],
    ["", "out"],
    ["OK", "out"],
    ["Low", "out"],
    ["gone", "out"],
  ])("stock_state %p becomes %p", async (raw, expected) => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "A")]);
    h.db.applyServerRows("item_price_state", [price("a", 100, raw)]);
    expect((await one(h, "a")).stockState).toBe(expected);
  });

  it.each([
    [56000, 56000],
    ["56000", 56000],
    ["56000.00", 56000],
    ["56000.0", 56000],
    [0, 0],
    ["0", 0],
    [null, null],
    ["", null],
    ["  ", null],
    ["abc", null],
    ["12.5", null],
    [12.5, null],
    ["-1", null],
    [-1, null],
    ["1e3", null],
    ["9007199254740993", null],
    [Number.NaN, null],
    [" 5", null],
    ["5.", null],
    [".5", null],
  ])("current_price %p becomes %p", async (raw, expected) => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "A")]);
    h.db.applyServerRows("item_price_state", [price("a", raw)]);
    expect((await one(h, "a")).currentPrice).toBe(expected);
  });

  it("an out row keeps its price; a low row without price stays null", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "A"), item("b", "B")]);
    h.db.applyServerRows("item_price_state", [
      price("a", "700", "out"),
      price("b", null, "low"),
    ]);
    expect(await one(h, "a")).toMatchObject({
      currentPrice: 700,
      stockState: "out",
    });
    expect(await one(h, "b")).toMatchObject({
      currentPrice: null,
      stockState: "low",
    });
  });
});

describe("sellable: order and search", () => {
  it("orders A to Z case-insensitively, ties by id", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [
      item("5", "banana"),
      item("2", "apple"),
      item("1", "Apple"),
      item("4", "Cherry"),
    ]);
    expect(await names(h)).toEqual(["Apple", "apple", "banana", "Cherry"]);
    h.db.applyServerRows("items", [item("b1", "Rice"), item("a1", "Rice")]);
    const w = watch(h, "rice");
    await settle();
    expect(w.last().map((r) => r.id)).toEqual(["a1", "b1"]);
    w.stop();
  });

  it("does not fold non-ASCII; sorts by byte after ASCII", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [
      item("1", "Épi"),
      item("2", "zebra"),
      item("3", "épi"),
    ]);
    expect(await names(h)).toEqual(["zebra", "Épi", "épi"]);
  });

  describe("search", () => {
    const seed = (h: Harness) =>
      h.db.applyServerRows("items", [
        item("1", "Milk tin", { barcode: "999", unit: "bag" }),
        item("2", "50% off"),
        item("3", "a_b"),
        item("4", "axb"),
        item("5", "c\\d"),
        item("6", "cxd"),
      ]);

    it("substring, case-insensitive, trimmed, inner space kept", async () => {
      const h = makeHarness();
      seed(h);
      expect(await names(h, "mil")).toEqual(["Milk tin"]);
      expect(await names(h, "  MILK \t\n")).toEqual(["Milk tin"]);
      expect(await names(h, "ilk t")).toEqual(["Milk tin"]);
      expect(await names(h, "zzz")).toEqual([]);
    });

    it("empty and whitespace give every active item", async () => {
      const h = makeHarness();
      seed(h);
      expect(await names(h, "")).toHaveLength(6);
      expect(await names(h, " \t\n ")).toHaveLength(6);
    });

    it("%, _ and \\ match literally", async () => {
      const h = makeHarness();
      seed(h);
      expect(await names(h, "%")).toEqual(["50% off"]);
      expect(await names(h, "_")).toEqual(["a_b"]);
      expect(await names(h, "\\")).toEqual(["c\\d"]);
    });

    it("matches the name only, not barcode or unit", async () => {
      const h = makeHarness();
      seed(h);
      expect(await names(h, "999")).toEqual([]);
      expect(await names(h, "bag")).toEqual([]);
    });
  });

  it("has no result limit", async () => {
    const h = makeHarness();
    h.db.applyServerRows(
      "items",
      Array.from({ length: 300 }, (_, i) => item(`i${i}`, `Item ${i}`)),
    );
    expect(await names(h)).toHaveLength(300);
  });

  it("never returns inactive items or orphan price rows", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [
      item("a", "Live"),
      item("b", "Dead", { active: 0 }),
    ]);
    h.db.applyServerRows("item_price_state", [
      price("b", 5),
      price("ghost", 9),
    ]);
    expect(await names(h)).toEqual(["Live"]);
  });
});

describe("sellable.watch", () => {
  it("calls back asynchronously, then after each change, without a new watch", async () => {
    const db = new SpyDatabase();
    const h = makeHarness({ db });
    db.applyServerRows("items", [item("a", "Milk")]);
    const w = watch(h);
    expect(w.calls).toHaveLength(0);
    await settle();
    expect(w.calls).toHaveLength(1);

    db.applyServerRows("item_price_state", [price("a", "500")]);
    expect(w.last()[0]).toMatchObject({ currentPrice: 500, stockState: "ok" });
    db.applyServerRows("item_price_state", [price("a", "500", "low")]);
    expect(w.last()[0]!.stockState).toBe("low");
    db.applyServerRows("items", [item("a", "Milk 2")]);
    expect(w.last()[0]!.name).toBe("Milk 2");
    db.applyServerRows("items", [item("b", "New")]);
    expect(w.last().map((r) => r.name)).toEqual(["Milk 2", "New"]);
    db.applyServerRows("items", [item("b", "New", { active: 0 })]);
    expect(w.last().map((r) => r.name)).toEqual(["Milk 2"]);
    db.removeServerRows("items", ["a"]);
    expect(w.last()).toEqual([]);
    expect(db.watchCalls).toBe(1);
    w.stop();
  });

  it("a removed price row reverts to null / out and queues no upload", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "Milk")]);
    h.db.applyServerRows("item_price_state", [price("a", "500")]);
    const w = watch(h);
    await settle();
    expect(w.last()[0]!.currentPrice).toBe(500);
    h.db.removeServerRows("item_price_state", ["a"]);
    expect(w.last()[0]).toMatchObject({
      currentPrice: null,
      stockState: "out",
    });
    expect(h.db.rows("item_price_state")).toEqual([]);
    expect(await h.layer.pendingCount()).toBe(0);
    w.stop();
  });

  it("the price row arriving after the item row fills in the values", async () => {
    const h = makeHarness();
    const w = watch(h);
    await settle();
    h.db.applyServerRows("items", [item("a", "Milk")]);
    expect(w.last()[0]).toMatchObject({
      currentPrice: null,
      stockState: "out",
    });
    const before = w.calls.length;
    h.db.applyServerRows("item_price_state", [price("a", "900", "low")]);
    expect(w.calls.length).toBe(before + 1);
    expect(w.last()[0]).toMatchObject({ currentPrice: 900, stockState: "low" });
    w.stop();
  });

  it("stop is final, harmless twice, and independent per watch", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "Milk"), item("b", "Rice")]);
    h.db.applyServerRows("item_price_state", [price("a", 1)]);
    const milk = watch(h, "milk");
    const rice = watch(h, "rice");
    await settle();
    milk.stop();
    milk.stop();
    const n = milk.calls.length;
    const m = rice.calls.length;
    h.db.applyServerRows("item_price_state", [price("a", 2)]);
    h.db.applyServerRows("items", [item("b", "Rice", { unit: "kg" })]);
    expect(milk.calls).toHaveLength(n);
    expect(rice.calls.length).toBe(m + 2);
    rice.stop();
  });

  it("a stop before the first result means no call at all", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "Milk")]);
    const w = watch(h);
    w.stop();
    await settle();
    expect(w.calls).toHaveLength(0);
  });

  it("a read error keeps the previous list and never reaches the caller", () => {
    const db = withOverrides({
      watch: (_sql, _params, handler) => {
        handler.onError?.(new Error("x"));
        handler.onResult([
          {
            id: "a",
            name: "Milk",
            barcode: null,
            unit: "each",
            current_price: "5",
            stock_state: "ok",
          },
        ]);
      },
    });
    const calls: SellableItem[][] = [];
    const h = makeHarness({ db });
    expect(() =>
      h.layer.sellable.watch("", (rows) => calls.push(rows)),
    ).not.toThrow();
    expect(calls).toEqual([
      [
        {
          id: "a",
          name: "Milk",
          barcode: null,
          unit: "each",
          currentPrice: 5,
          stockState: "ok",
        },
      ],
    ]);
  });

  it("supplies an onError that swallows the error", () => {
    let handler: WatchHandler | undefined;
    const db = withOverrides({
      watch: (_s, _p, hd) => {
        handler = hd;
      },
    });
    makeHarness({ db }).layer.sellable.watch("", () => undefined);
    expect(handler!.onError).toBeDefined();
    expect(() => handler!.onError!(new Error("boom"))).not.toThrow();
  });

  it("a synchronous db.watch failure propagates", () => {
    const db = withOverrides({
      watch: () => {
        throw new Error("sync");
      },
    });
    expect(() =>
      makeHarness({ db }).layer.sellable.watch("", () => undefined),
    ).toThrow("sync");
  });

  it("sign-out empties a running watch and never calls a stopped one", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "Milk")]);
    const running = watch(h);
    const stopped = watch(h);
    await settle();
    stopped.stop();
    const n = stopped.calls.length;
    await h.layer.clearLocalData({ discardPending: true });
    expect(running.last()).toEqual([]);
    expect(stopped.calls).toHaveLength(n);
    running.stop();
  });

  it("handles about 5,000 items with one watch and no per-row reads", async () => {
    const db = new SpyDatabase();
    const h = makeHarness({ db });
    const pad = (i: number) => String(i).padStart(5, "0");
    const rows = Array.from({ length: 5000 }, (_, i) =>
      item(`id${pad(i)}`, `Item ${pad(i)}`),
    );
    db.applyServerRows("items", rows);
    db.applyServerRows(
      "item_price_state",
      rows.filter((_, i) => i % 10 !== 0).map((r) => price(r.id, "100")),
    );
    db.getAllCalls = 0;
    const w = watch(h);
    await settle();
    expect(w.calls).toHaveLength(1);
    expect(w.last()).toHaveLength(5000);
    expect(w.last().map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(w.last().filter((r) => r.currentPrice === null)).toHaveLength(500);
    db.applyServerRows("item_price_state", [price("id00001", "250")]);
    expect(w.calls).toHaveLength(2);
    expect(w.last()).toHaveLength(5000);
    expect(w.last()[1]!.currentPrice).toBe(250);
    expect(db.watchCalls).toBe(1);
    expect(db.getAllCalls).toBe(0);
    w.stop();
  });

  it("gives a buyer's phone (items only) active items as null / out", async () => {
    const h = makeHarness({ userId: USER_B });
    h.db.applyServerRows("items", [
      item("a", "Live"),
      item("b", "Dead", { active: 0 }),
    ]);
    const w = watch(h);
    await settle();
    expect(w.last()).toEqual([
      {
        id: "a",
        name: "Live",
        barcode: null,
        unit: "each",
        currentPrice: null,
        stockState: "out",
      },
    ]);
    w.stop();
  });
});

describe("sellable.findByBarcode", () => {
  const seed = (h: Harness) => {
    h.db.applyServerRows("items", [
      item("a", "Milk", { barcode: "0036000291452" }),
      item("b", "Off", { barcode: "OFF1", active: 0 }),
      item("c", "Dup2", { barcode: "DUP" }),
      item("d", "Dup1", { barcode: "DUP" }),
      item("e", "Empty", { barcode: "" }),
      item("f", "Null"),
      item("g", "Case", { barcode: "AbC" }),
      item("h", "Pct", { barcode: "50%" }),
      item("i", "Und", { barcode: "a_b" }),
      item("j", "Other", { barcode: "axb" }),
    ]);
    h.db.applyServerRows("item_price_state", [price("a", "1200", "low")]);
  };

  it("finds an item with its price, or null/out without a price row", async () => {
    const h = makeHarness();
    seed(h);
    expect(await h.layer.sellable.findByBarcode("0036000291452")).toEqual({
      id: "a",
      name: "Milk",
      barcode: "0036000291452",
      unit: "each",
      currentPrice: 1200,
      stockState: "low",
    });
    expect(await h.layer.sellable.findByBarcode("AbC")).toMatchObject({
      id: "g",
      currentPrice: null,
      stockState: "out",
    });
  });

  it("is exact: no trimming, case, or UPC/EAN equivalence", async () => {
    const h = makeHarness();
    seed(h);
    const f = (b: string) => h.layer.sellable.findByBarcode(b);
    expect(await f("unknown")).toBeNull();
    expect(await f("0036000291452 ")).toBeNull();
    expect(await f("036000291452")).toBeNull();
    expect(await f("abc")).toBeNull();
    h.db.applyServerRows("items", [
      item("z", "Upc", { barcode: "036000291452" }),
    ]);
    expect((await f("0036000291452"))!.id).toBe("a");
    expect((await f("036000291452"))!.id).toBe("z");
  });

  it("ignores inactive items and takes the lowest id among active duplicates", async () => {
    const h = makeHarness();
    seed(h);
    expect(await h.layer.sellable.findByBarcode("OFF1")).toBeNull();
    h.db.applyServerRows("items", [
      item("0", "Hidden", { barcode: "DUP", active: 0 }),
    ]);
    expect((await h.layer.sellable.findByBarcode("DUP"))!.id).toBe("c");
  });

  it("blank returns null without querying; empty/null barcodes are never found", async () => {
    const db = new SpyDatabase();
    const h = makeHarness({ db });
    seed(h);
    db.getAllCalls = 0;
    expect(await h.layer.sellable.findByBarcode("")).toBeNull();
    expect(await h.layer.sellable.findByBarcode(" \t\n")).toBeNull();
    expect(db.getAllCalls).toBe(0);
  });

  it("uses = so % and _ are literal", async () => {
    const h = makeHarness();
    seed(h);
    expect((await h.layer.sellable.findByBarcode("50%"))!.id).toBe("h");
    expect((await h.layer.sellable.findByBarcode("a_b"))!.id).toBe("i");
    expect(await h.layer.sellable.findByBarcode("%")).toBeNull();
    expect(await h.layer.sellable.findByBarcode("_")).toBeNull();
  });

  it("rejects when the read fails", async () => {
    const db = withOverrides({
      getAll: async () => {
        throw new Error("read failed");
      },
    });
    await expect(
      makeHarness({ db }).layer.sellable.findByBarcode("x"),
    ).rejects.toThrow("read failed");
  });
});

describe("sellable: offline", () => {
  it("never calls fetch", async () => {
    const h = makeHarness();
    h.db.applyServerRows("items", [item("a", "Milk", { barcode: "111" })]);
    h.db.applyServerRows("item_price_state", [price("a", "5")]);
    const w = watch(h);
    await settle();
    expect(await h.layer.sellable.findByBarcode("111")).not.toBeNull();
    h.db.applyServerRows("item_price_state", [price("a", "6")]);
    w.stop();
    expect(h.server.requests).toHaveLength(0);
  });
});
