import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PaymentMethodSchema, RoleSchema } from "./index";
import {
  findDrift,
  snakeCase,
  type DbColumn,
  type DriftInput,
} from "./schema-drift";
import {
  IsoTimestampSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  UuidSchema,
} from "./primitives";

// No database here: a fake column list and a small schema.
const col = (
  column: string,
  dataType: string,
  nullable = false,
  udtName = dataType,
): DbColumn => ({ table: "things", column, dataType, udtName, nullable });

const thingShape = {
  id: UuidSchema,
  ownerRole: RoleSchema,
  title: z.string(),
  note: z.string().optional(),
  unitPrice: PesewasSchema,
  count: PositiveQuantitySchema,
  madeAt: IsoTimestampSchema,
  live: z.boolean(),
  ratio: z.number(),
  payBy: PaymentMethodSchema,
};
// superRefine, like the real schemas: `.shape` must still be readable
const ThingSchema = z.object(thingShape).superRefine(() => {});

const goodColumns = (): DbColumn[] => [
  col("id", "uuid"),
  col("owner_role", "USER-DEFINED", false, "app_role"),
  col("title", "text"),
  col("note", "text", true),
  col("unit_price", "numeric"),
  col("count", "integer"),
  col("made_at", "timestamp with time zone"),
  col("live", "boolean"),
  col("ratio", "double precision"),
  col("pay_method", "USER-DEFINED", false, "payment_method"),
];

const base = (): DriftInput => ({
  columns: goodColumns(),
  enums: {
    app_role: ["admin", "buyer", "cashier"],
    payment_method: ["cash", "card", "mobile_money"],
  },
  mappings: [
    {
      table: "things",
      schemaName: "Thing",
      schema: ThingSchema,
      renames: { payBy: "pay_method" },
    },
  ],
  enumMappings: [
    { schemaName: "RoleSchema", schema: RoleSchema, pgEnum: "app_role" },
    {
      schemaName: "PaymentMethodSchema",
      schema: PaymentMethodSchema,
      pgEnum: "payment_method",
    },
  ],
  noSchemaYet: {},
  exceptions: [],
});

const withColumns = (f: (c: DbColumn[]) => DbColumn[]): DriftInput => ({
  ...base(),
  columns: f(goodColumns()),
});
const replace = (name: string, next: DbColumn) => (c: DbColumn[]) =>
  c.map((x) => (x.column === name ? next : x));
const withSchema = (input: DriftInput, shape: z.ZodRawShape): DriftInput => ({
  ...input,
  mappings: [
    { ...input.mappings[0]!, schema: z.object({ ...thingShape, ...shape }) },
  ],
});

describe("findDrift", () => {
  it("reports nothing when schema and columns agree (numeric is accepted)", () => {
    expect(findDrift(base())).toEqual([]);
  });

  it("converts camelCase to snake_case", () => {
    expect(snakeCase("chargedUnitPrice")).toBe("charged_unit_price");
    expect(snakeCase("id")).toBe("id");
  });

  it("fails on a schema field with no column, naming both", () => {
    const input = withColumns((c) => c.filter((x) => x.column !== "made_at"));
    expect(findDrift(input)).toEqual([
      "Thing.madeAt has no column things.made_at",
    ]);
  });

  it("fails on a column with no field, naming table and column", () => {
    const input = withColumns((c) => [...c, col("extra", "text")]);
    expect(findDrift(input)).toEqual([
      "column things.extra has no field in Thing",
    ]);
  });

  it("fails when a not null column has an optional field and the reverse", () => {
    const a = withColumns(replace("title", col("title", "text", true)));
    expect(findDrift(a)).toEqual([
      "things.title (Thing.title): column is nullable but the field is required",
    ]);
    const b = withColumns(replace("note", col("note", "text", false)));
    expect(findDrift(b)).toEqual([
      "things.note (Thing.note): column is not null but the field is optional",
    ]);
  });

  it("fails on a wrong type", () => {
    const a = withColumns(replace("live", col("live", "text")));
    expect(findDrift(a)).toEqual([
      "things.live (Thing.live): boolean field needs a boolean column but the column is text",
    ]);
  });

  it("fails on a pesewas or quantity field over real, double precision, text or money; accepts numeric, integer, bigint", () => {
    for (const bad of ["real", "double precision", "text", "money"]) {
      for (const [name, field] of [
        ["unit_price", "unitPrice"],
        ["count", "count"],
      ] as const) {
        const input = withColumns(replace(name, col(name, bad)));
        expect(findDrift(input)).toEqual([
          `things.${name} (Thing.${field}): money or quantity field needs a numeric or integer or bigint column but the column is ${bad}`,
        ]);
      }
    }
    for (const ok of ["numeric", "integer", "bigint"]) {
      const input = withColumns(replace("unit_price", col("unit_price", ok)));
      expect(findDrift(input)).toEqual([]);
    }
  });

  it("fails on an enum column with a plain string field", () => {
    const input = withSchema(base(), { ownerRole: z.string() });
    expect(findDrift(input)).toEqual([
      "things.owner_role (Thing.ownerRole): column is enum app_role but the field is not an enum (string)",
    ]);
  });

  it("fails on an enum field over a non-enum column", () => {
    const input = withSchema(base(), { title: RoleSchema });
    expect(findDrift(input)).toEqual([
      "things.title (Thing.title): field is an enum but the column type is text",
    ]);
  });

  it("fails on an enum value on one side only, naming the value; order is ignored", () => {
    const a = base();
    a.enums.app_role = ["admin", "buyer", "cashier", "owner"];
    expect(findDrift(a)).toEqual([
      'enum app_role: value "owner" is in the database only (missing from RoleSchema)',
    ]);
    const b = base();
    b.enums.app_role = ["admin", "cashier"];
    expect(findDrift(b)).toEqual([
      'enum app_role: value "buyer" is in RoleSchema only',
    ]);
    const reordered = base();
    reordered.enums.app_role = ["cashier", "admin", "buyer"];
    expect(findDrift(reordered)).toEqual([]);
  });

  it("fails on a table in neither list, and on a listed table that is gone", () => {
    const a = base();
    a.columns.push({ ...col("id", "uuid"), table: "new_table" });
    expect(findDrift(a)).toEqual([
      'table new_table is in neither the schema mapping nor the "no shared schema yet" list',
    ]);
    a.noSchemaYet = { new_table: "no schema yet" };
    expect(findDrift(a)).toEqual([]);
    a.noSchemaYet = { new_table: "x", gone: "y" };
    expect(findDrift(a)).toEqual(["table gone is listed but does not exist"]);
  });

  it("accepts a listed exception and fails when it is stale", () => {
    const input = withColumns((c) => [
      ...c,
      col("created_at", "timestamp with time zone"),
    ]);
    input.exceptions = [
      { name: "things.created_at", side: "database", reason: "server only" },
    ];
    expect(findDrift(input)).toEqual([]);

    const stale = base();
    stale.exceptions = [
      { name: "things.created_at", side: "database", reason: "server only" },
    ];
    expect(findDrift(stale)).toEqual([
      "stale exception things.created_at (database): no such difference exists any more",
    ]);

    // the wrong side does not cover the difference
    const wrongSide = withColumns((c) => [...c, col("created_at", "text")]);
    wrongSide.exceptions = [
      { name: "things.created_at", side: "schema", reason: "wrong side" },
    ];
    expect(findDrift(wrongSide)).toEqual([
      "column things.created_at has no field in Thing",
      "stale exception things.created_at (schema): no such difference exists any more",
    ]);
  });

  it("checks an array field against the mapped child table", () => {
    const Line = z.object({ id: UuidSchema });
    const Parent = z.object({ id: UuidSchema, lines: z.array(Line).min(1) });
    const input: DriftInput = {
      columns: [
        { ...col("id", "uuid"), table: "parents" },
        { ...col("id", "uuid"), table: "lines" },
      ],
      enums: {},
      mappings: [
        {
          table: "parents",
          schemaName: "Parent",
          schema: Parent,
          arrays: { lines: "lines" },
        },
        { table: "lines", schemaName: "Line", schema: Line },
      ],
      enumMappings: [],
      noSchemaYet: {},
      exceptions: [],
    };
    expect(findDrift(input)).toEqual([]);
    input.mappings[1] = {
      ...input.mappings[1]!,
      schema: z.object({ id: UuidSchema }),
    };
    expect(findDrift(input)).toEqual([
      "Parent.lines must be an array of Line (table lines)",
    ]);
  });
});
