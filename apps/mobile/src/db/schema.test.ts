import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SCHEMA_DEF } from "./schema-def";

const syncConfig = readFileSync(
  resolve(__dirname, "../../../../powersync/sync-config.yaml"),
  "utf8",
);

interface Stream {
  name: string;
  table: string;
  columns: string[];
}

/** Reads each stream's source table and the names the phone receives. */
function parseStreams(text: string): Stream[] {
  const streams: Stream[] = [];
  const block = /^ {2}(\w+):\s*\n((?: {4}.*\n?)+)/gm;
  const streamsText = text.slice(text.indexOf("\nstreams:"));
  for (const m of streamsText.matchAll(block)) {
    const query = /query:\s*>-\s*\n((?: {6}.*\n?)+)/.exec(m[2]!);
    if (!query) continue;
    const sql = query[1]!.replace(/\s+/g, " ").trim();
    const select = /^SELECT (.+?) FROM (\w+)/.exec(sql);
    if (!select) throw new Error(`cannot read stream ${m[1]}`);
    const columns = select[1]!.split(",").map((c) => {
      const parts = c.trim().split(/\s+AS\s+/i);
      return parts[parts.length - 1]!.trim();
    });
    streams.push({ name: m[1]!, table: select[2]!, columns });
  }
  return streams;
}

const streams = parseStreams(syncConfig);
const declared = (table: string): string[] =>
  Object.keys(
    (SCHEMA_DEF as Record<string, { columns: Record<string, string> }>)[table]!
      .columns,
  ).sort();

describe("schema-def against powersync/sync-config.yaml [A3]", () => {
  it("finds every stream", () => {
    expect(streams.map((s) => s.name).sort()).toEqual([
      "buyer_items",
      "buyer_purchase_submissions",
      "cashier_item_price_state",
      "cashier_items",
      "cashier_refunds",
      "cashier_sale_lines",
      "cashier_sales",
      "cashier_shifts",
    ]);
  });

  it.each(streams)(
    "stream $name: the local $table has exactly the selected columns",
    (stream) => {
      // `id` is added by PowerSync itself; `item_id AS id` adds no extra column.
      const selected = stream.columns.filter((c) => c !== "id").sort();
      expect(declared(stream.table)).toEqual(selected);
    },
  );

  it("items is the only table fed by two streams (cashier_items, buyer_items)", () => {
    const byTable = new Map<string, string[]>();
    for (const s of streams) {
      byTable.set(s.table, [...(byTable.get(s.table) ?? []), s.name]);
    }
    const shared = [...byTable].filter(([, names]) => names.length > 1);
    expect(shared).toEqual([["items", ["cashier_items", "buyer_items"]]]);
  });

  it("has a local table for every stream table plus the two local-only tables", () => {
    const expected = new Set(streams.map((s) => s.table));
    const synced = Object.entries(SCHEMA_DEF)
      .filter(([, def]) => !("localOnly" in def))
      .map(([name]) => name);
    expect(new Set(synced)).toEqual(expected);
    const localOnly = Object.entries(SCHEMA_DEF)
      .filter(([, def]) => "localOnly" in def)
      .map(([name]) => name)
      .sort();
    expect(localOnly).toEqual([
      "failed_uploads",
      "local_meta",
      "photo_uploads",
    ]);
  });

  it("indexes items.barcode, items.name and sale_lines.sale_id", () => {
    expect(Object.values(SCHEMA_DEF.items.indexes)).toEqual(
      expect.arrayContaining([["barcode"], ["name"]]),
    );
    expect(Object.values(SCHEMA_DEF.sale_lines.indexes)).toEqual([["sale_id"]]);
  });

  it("detects a column added on either side", () => {
    const withExtra = parseStreams(
      syncConfig.replace(
        "SELECT id, name, barcode, unit, active FROM items\n      WHERE active",
        "SELECT id, name, barcode, unit, active, cost_price FROM items\n      WHERE active",
      ),
    );
    const items = withExtra.find((s) => s.name === "cashier_items")!;
    expect(declared("items")).not.toEqual(
      items.columns.filter((c) => c !== "id").sort(),
    );
  });
});

describe("forbidden columns [A4]", () => {
  const forbidden = [
    "cost_price",
    "selling_price",
    "unit_price_expected",
    "expected_cash",
    "cash_variance",
    "card_total",
    "mobile_money_total",
    "reorder_threshold",
    "target_stock",
    "created_by",
    "photo_checked_at",
  ];

  it("no local table has any of them", () => {
    for (const [table, def] of Object.entries(SCHEMA_DEF)) {
      for (const name of forbidden) {
        expect([table, name in def.columns]).toEqual([table, false]);
      }
    }
  });

  it("never declares id (PowerSync adds it)", () => {
    for (const def of Object.values(SCHEMA_DEF)) {
      expect("id" in def.columns).toBe(false);
    }
  });
});

describe("SDK imports [A5]", () => {
  const dir = __dirname;
  const files: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(dir);

  const runtimeSdkImport =
    /^\s*(?:import\s+(?!type\b)[^;]*?from\s+|(?:await\s+)?import\(\s*|(?:const|let|var)\s+[^=]*=\s*require\(\s*)["'](?:@powersync|@op-engineering)[^"']*["']/m;

  it("only schema.ts and powersync.ts import the SDK at runtime", () => {
    const offenders = files
      .filter((f) => runtimeSdkImport.test(readFileSync(f, "utf8")))
      .map((f) => f.slice(dir.length + 1).replace(/\\/g, "/"))
      .sort();
    expect(offenders).toEqual(["powersync.ts", "schema.ts"]);
  });

  it("no test imports the SDK at all", () => {
    const anySdkImport =
      /^\s*import\s[^;]*?from\s+["'](?:@powersync|@op-engineering)/m;
    const offenders = files
      .filter((f) => /\.test\.ts$/.test(f))
      .filter((f) => anySdkImport.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("only photos/files.ts imports expo-file-system at runtime, and no connectivity package is imported", () => {
    const runtimeImport = (name: string) =>
      new RegExp(
        String.raw`^\s*(?:import\s+(?!type\b)[^;]*?from\s+|(?:await\s+)?import\(\s*|(?:const|let|var)\s+[^=]*=\s*require\(\s*)["']${name}`,
        "m",
      );
    const offenders = (name: string) =>
      files
        .filter((f) => runtimeImport(name).test(readFileSync(f, "utf8")))
        .map((f) => f.slice(dir.length + 1).replace(/\\/g, "/"))
        .sort();
    expect(offenders("expo-file-system")).toEqual(["photos/files.ts"]);
    expect(offenders("@react-native-community/netinfo")).toEqual([]);
    expect(offenders("expo-network")).toEqual([]);
  });

  it("powersync.ts uses the SDK database with the op-sqlite default factory and connects it", () => {
    const source = readFileSync(join(dir, "powersync.ts"), "utf8");
    expect(source).toMatch(/new PowerSyncDatabase\(/);
    expect(source).toMatch(/db\.connect\(/);
    expect(source).not.toMatch(/randomUUID/);
  });
});
