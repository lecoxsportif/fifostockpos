import type { ZodType } from "zod";
import {
  IsoTimestampSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  QuantitySchema,
  UuidSchema,
} from "./primitives";

/**
 * Comparison of the shared zod schemas with the live database catalog (#55).
 * Pure: it takes the facts as data and returns a list of problems, so it is tested
 * without a database (schema-drift.test.ts). The database-backed run is
 * schema-drift.db.spec.ts, started by `pnpm test:schema`.
 */

/** One row of information_schema.columns for a base table in the public schema. */
export type DbColumn = {
  table: string;
  column: string;
  /** information_schema data_type, e.g. "numeric", "uuid", "USER-DEFINED" */
  dataType: string;
  /** Type name, e.g. "payment_method" for an enum column */
  udtName: string;
  nullable: boolean;
};

/** Postgres enum name to its values */
export type DbEnums = Record<string, string[]>;

/** A zod object schema; only `.shape` is read, so a schema with superRefine works too. */
export type ObjectSchema = ZodType & { shape: Record<string, ZodType> };

export type TableMapping = {
  table: string;
  schemaName: string;
  schema: ObjectSchema;
  /** Schema field to column, where camelCase to snake_case is not the name */
  renames?: Record<string, string>;
  /** A field that holds rows of another mapped table: field to that table */
  arrays?: Record<string, string>;
};

export type EnumMapping = {
  schemaName: string;
  schema: ZodType;
  pgEnum: string;
};

/**
 * A reviewed difference. `name` is `table.column` (side "database" or "both") or
 * `Schema.field` (side "schema").
 */
export type Exception = {
  name: string;
  side: "database" | "schema" | "both";
  reason: string;
};

export type DriftInput = {
  columns: DbColumn[];
  enums: DbEnums;
  mappings: TableMapping[];
  enumMappings: EnumMapping[];
  /** Tables with no shared schema yet: table to the one-line reason */
  noSchemaYet: Record<string, string>;
  exceptions: Exception[];
};

type Def = {
  type: string;
  format?: string;
  innerType?: ZodType;
  element?: ZodType;
  entries?: Record<string, string>;
};
const defOf = (s: ZodType): Def =>
  (s as unknown as { _zod: { def: Def } })._zod.def;

type FieldKind =
  | "uuid"
  | "timestamp"
  | "string"
  | "boolean"
  | "money"
  | "number"
  | "enum"
  | "array"
  | "unknown";

type FieldInfo = { kind: FieldKind; optional: boolean; inner: ZodType };

const MONEY: ZodType[] = [
  PesewasSchema,
  QuantitySchema,
  PositiveQuantitySchema,
];

/** Strip optional and nullable wrappers and say what the field underneath is. */
export function describeField(field: ZodType): FieldInfo {
  let inner = field;
  let optional = false;
  for (;;) {
    const def = defOf(inner);
    if ((def.type === "optional" || def.type === "nullable") && def.innerType) {
      optional = true;
      inner = def.innerType;
    } else break;
  }
  const def = defOf(inner);
  let kind: FieldKind = "unknown";
  if (MONEY.includes(inner)) kind = "money";
  else if (inner === UuidSchema || def.format === "uuid") kind = "uuid";
  else if (inner === IsoTimestampSchema || def.format === "datetime")
    kind = "timestamp";
  else if (def.type === "string") kind = "string";
  else if (def.type === "boolean") kind = "boolean";
  else if (def.type === "number") kind = "number";
  else if (def.type === "enum") kind = "enum";
  else if (def.type === "array") kind = "array";
  return { kind, optional, inner };
}

const ALLOWED_COLUMN_TYPES: Record<string, string[]> = {
  uuid: ["uuid"],
  timestamp: ["timestamp with time zone"],
  string: ["text"],
  boolean: ["boolean"],
  // numeric is on purpose (see the migrations); real, double precision, text, money are drift
  money: ["numeric", "integer", "bigint"],
  number: ["double precision"],
};

export const snakeCase = (name: string) =>
  name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

type Finding = {
  key: string;
  side: Exception["side"];
  message: string;
  /** Findings that an exception may cover */
  excusable: boolean;
};

const enumValues = (s: ZodType) => Object.values(defOf(s).entries ?? {});

function diffValues(schemaValues: string[], dbValues: string[]) {
  return {
    schemaOnly: schemaValues.filter((v) => !dbValues.includes(v)),
    dbOnly: dbValues.filter((v) => !schemaValues.includes(v)),
  };
}

/** Every problem found, as a message naming table, column and schema field. Empty if none. */
export function findDrift(input: DriftInput): string[] {
  const { columns, enums, mappings, enumMappings, noSchemaYet, exceptions } =
    input;
  const findings: Finding[] = [];
  const add = (
    key: string,
    side: Exception["side"],
    message: string,
    excusable = true,
  ) => findings.push({ key, side, message, excusable });

  // Tables: every one is mapped or listed, and neither list names a table that is gone
  const dbTables = [...new Set(columns.map((c) => c.table))];
  const mapped = new Set(mappings.map((m) => m.table));
  for (const t of dbTables) {
    if (!mapped.has(t) && !(t in noSchemaYet))
      add(
        t,
        "database",
        `table ${t} is in neither the schema mapping nor the "no shared schema yet" list`,
        false,
      );
  }
  for (const t of [...mapped, ...Object.keys(noSchemaYet)]) {
    if (!dbTables.includes(t))
      add(t, "schema", `table ${t} is listed but does not exist`, false);
  }
  for (const t of Object.keys(noSchemaYet)) {
    if (mapped.has(t)) add(t, "schema", `table ${t} is in both lists`, false);
  }

  // Enums, by value set
  for (const e of enumMappings) {
    const dbValues = enums[e.pgEnum];
    if (!dbValues) {
      add(
        e.pgEnum,
        "schema",
        `enum ${e.pgEnum} (${e.schemaName}) does not exist in the database`,
        false,
      );
      continue;
    }
    const { schemaOnly, dbOnly } = diffValues(enumValues(e.schema), dbValues);
    for (const v of schemaOnly)
      add(
        e.pgEnum,
        "schema",
        `enum ${e.pgEnum}: value "${v}" is in ${e.schemaName} only`,
        false,
      );
    for (const v of dbOnly)
      add(
        e.pgEnum,
        "database",
        `enum ${e.pgEnum}: value "${v}" is in the database only (missing from ${e.schemaName})`,
        false,
      );
  }

  // Columns
  for (const m of mappings) {
    const cols = columns.filter((c) => c.table === m.table);
    if (cols.length === 0) continue;
    const renames = m.renames ?? {};
    const arrays = m.arrays ?? {};
    const seen = new Set<string>();

    for (const [field, zod] of Object.entries(m.schema.shape)) {
      const where = `${m.schemaName}.${field}`;
      const info = describeField(zod);

      if (field in arrays) {
        const target = mappings.find((x) => x.table === arrays[field]);
        const elem =
          info.kind === "array" ? defOf(info.inner).element : undefined;
        if (!target || elem !== target.schema)
          add(
            where,
            "schema",
            `${where} must be an array of ${target?.schemaName ?? arrays[field]} (table ${arrays[field]})`,
            false,
          );
        continue;
      }

      const colName = renames[field] ?? snakeCase(field);
      const col = cols.find((c) => c.column === colName);
      if (!col) {
        add(where, "schema", `${where} has no column ${m.table}.${colName}`);
        continue;
      }
      seen.add(col.column);
      const at = `${m.table}.${col.column} (${where})`;

      if (col.nullable !== info.optional)
        add(
          `${m.table}.${col.column}`,
          "both",
          `${at}: column is ${col.nullable ? "nullable" : "not null"} but the field is ${info.optional ? "optional" : "required"}`,
        );

      if (col.dataType === "USER-DEFINED") {
        const pair = enumMappings.find((e) => e.pgEnum === col.udtName);
        if (!pair)
          add(
            `${m.table}.${col.column}`,
            "both",
            `${at}: column type ${col.udtName} has no entry in the enum list`,
            false,
          );
        else if (info.kind !== "enum")
          add(
            `${m.table}.${col.column}`,
            "both",
            `${at}: column is enum ${col.udtName} but the field is not an enum (${info.kind})`,
          );
        else if (info.inner !== pair.schema)
          add(
            `${m.table}.${col.column}`,
            "both",
            `${at}: column is enum ${col.udtName} but the field is not ${pair.schemaName}`,
          );
      } else if (info.kind === "enum") {
        add(
          `${m.table}.${col.column}`,
          "both",
          `${at}: field is an enum but the column type is ${col.dataType}`,
        );
      } else {
        const allowed = ALLOWED_COLUMN_TYPES[info.kind];
        if (!allowed)
          add(
            `${m.table}.${col.column}`,
            "both",
            `${at}: field type ${info.kind} is not supported by the check`,
          );
        else if (!allowed.includes(col.dataType))
          add(
            `${m.table}.${col.column}`,
            "both",
            `${at}: ${info.kind === "money" ? "money or quantity field" : `${info.kind} field`} needs a ${allowed.join(" or ")} column but the column is ${col.dataType}`,
          );
      }
    }

    for (const col of cols) {
      if (!seen.has(col.column))
        add(
          `${m.table}.${col.column}`,
          "database",
          `column ${m.table}.${col.column} has no field in ${m.schemaName}`,
        );
    }
  }

  // Exceptions: each covers one finding, and an unused one is stale
  const problems: string[] = [];
  const used = new Set<Exception>();
  for (const f of findings) {
    const ex = f.excusable
      ? exceptions.find((e) => e.name === f.key && e.side === f.side)
      : undefined;
    if (ex) used.add(ex);
    else problems.push(f.message);
  }
  for (const e of exceptions) {
    if (!used.has(e))
      problems.push(
        `stale exception ${e.name} (${e.side}): no such difference exists any more`,
      );
  }
  return problems;
}
