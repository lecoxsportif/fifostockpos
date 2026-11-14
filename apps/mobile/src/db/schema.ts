import { column, Schema, Table } from "@powersync/react-native";
import { SCHEMA_DEF, type ColumnKind, type TableDef } from "./schema-def";

const COLUMN = {
  text: column.text,
  integer: column.integer,
  real: column.real,
} satisfies Record<ColumnKind, unknown>;

function buildTable(def: TableDef): Table {
  const columns: Record<string, typeof column.text> = {};
  for (const [name, kind] of Object.entries(def.columns)) {
    columns[name] = COLUMN[kind];
  }
  const indexes: Record<string, string[]> = {};
  for (const [name, cols] of Object.entries(def.indexes ?? {})) {
    indexes[name] = [...cols];
  }
  return new Table(columns, { localOnly: def.localOnly ?? false, indexes });
}

const tables: Record<string, Table> = {};
for (const [name, def] of Object.entries(SCHEMA_DEF)) {
  tables[name] = buildTable(def);
}

/** The PowerSync schema, built from `schema-def.ts`. */
export const schema = new Schema(tables);
