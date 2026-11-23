import type { Reply } from "./fake-supabase";

// A small PostgREST query engine for the dashboard tests: filters (`eq`, `neq`, `gt`, `gte`,
// `lt`, `lte`, `ilike`, `not.is.null`, `or=(...)` with `and(...)`), `order` with `nullslast`
// and embedded `col(role)`, `limit`, `offset`, `Prefer: count=exact` and the 416 of an offset
// past the end. It answers what the pages ask, not all of PostgREST.

export type Row = Record<string, unknown>;

const TIME = /^\d{4}-\d{2}-\d{2}T/;
/** The order of Postgres enum values the dashboard sorts on. */
const ENUM_RANK: Record<string, number> = { queued: 0, active: 1, depleted: 2 };

function valueAt(row: Row, col: string): unknown {
  const embedded = /^(\w+)\((\w+)\)$/.exec(col) ?? /^(\w+)\.(\w+)$/.exec(col);
  if (embedded) {
    const inner = row[embedded[1]!];
    return inner && typeof inner === "object"
      ? (inner as Row)[embedded[2]!]
      : null;
  }
  return row[col];
}

const isNull = (v: unknown) => v === null || v === undefined;

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string") {
    if (TIME.test(a) && TIME.test(b)) return Date.parse(a) - Date.parse(b);
    if (a in ENUM_RANK && b in ENUM_RANK) return ENUM_RANK[a]! - ENUM_RANK[b]!;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return Number(a) - Number(b);
}

/** The argument of a filter as the type of the value it is compared with. */
function coerce(value: unknown, arg: string): unknown {
  if (typeof value === "number") return Number(arg);
  if (typeof value === "boolean") return arg === "true";
  return arg;
}

function likeRegex(raw: string): RegExp {
  let text = raw;
  if (text.startsWith('"') && text.endsWith('"')) {
    text = text.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && i + 1 < text.length) {
      out += text[i + 1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i++;
    } else if (c === "*") out += ".*";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "is");
}

function matchOp(value: unknown, op: string, arg: string): boolean {
  if (op === "not.is") return arg === "null" ? !isNull(value) : true;
  if (op === "is") return arg === "null" ? isNull(value) : true;
  if (isNull(value)) return op === "neq";
  if (op === "ilike") return likeRegex(arg).test(String(value));
  const target = coerce(value, arg);
  const c =
    typeof value === "boolean"
      ? Number(value) - Number(target)
      : compareValues(value, target);
  if (op === "eq") return c === 0;
  if (op === "neq") return c !== 0;
  if (op === "gt") return c > 0;
  if (op === "gte") return c >= 0;
  if (op === "lt") return c < 0;
  if (op === "lte") return c <= 0;
  throw new Error(`Unsupported filter ${op}`);
}

/** Splits at the commas outside parentheses and double quotes. */
function splitTop(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

function matchTerm(row: Row, term: string): boolean {
  if (term.startsWith("and(") && term.endsWith(")"))
    return splitTop(term.slice(4, -1)).every((t) => matchTerm(row, t));
  const first = term.indexOf(".");
  const col = term.slice(0, first);
  const rest = term.slice(first + 1);
  const second = rest.indexOf(".");
  const op = rest.slice(0, second);
  return matchOp(valueAt(row, col), op, rest.slice(second + 1));
}

const RESERVED = new Set(["select", "order", "limit", "offset", "or"]);

function sortRows(rows: Row[], order: string): Row[] {
  const keys = order.split(",").map((part) => {
    const [col, dir, nulls] = part.split(".") as [string, string?, string?];
    return { col, desc: dir === "desc", nullsLast: nulls === "nullslast" };
  });
  return [...rows].sort((x, y) => {
    for (const k of keys) {
      const a = valueAt(x, k.col);
      const b = valueAt(y, k.col);
      if (isNull(a) || isNull(b)) {
        if (isNull(a) && isNull(b)) continue;
        // Postgres: nulls are larger, so they come last ascending and first descending
        const nullFirst = k.nullsLast ? false : k.desc;
        return isNull(a) === nullFirst ? -1 : 1;
      }
      const c = compareValues(a, b);
      if (c !== 0) return k.desc ? -c : c;
    }
    return 0;
  });
}

/** Rows that pass the filters of the query, in the order it asks. Not paged. */
export function filterAndSort(rows: Row[], q: URLSearchParams): Row[] {
  let out = rows;
  for (const [key, value] of q.entries()) {
    if (RESERVED.has(key) || key.endsWith(".order")) continue;
    const dot = value.indexOf(".");
    const op = value.slice(0, dot);
    const notIs = value.startsWith("not.is.");
    out = out.filter((r) =>
      notIs
        ? matchOp(valueAt(r, key), "not.is", value.slice(7))
        : matchOp(valueAt(r, key), op, value.slice(dot + 1)),
    );
  }
  const or = q.get("or");
  if (or !== null) {
    const terms = splitTop(or.replace(/^\(/, "").replace(/\)$/, ""));
    out = out.filter((r) => terms.some((t) => matchTerm(r, t)));
  }
  const order = q.get("order");
  return order ? sortRows(out, order) : out;
}

/** The embedded history of each row, ordered as `<name>.order` asks. */
function embedOrder(rows: Row[], q: URLSearchParams): Row[] {
  for (const [key, value] of q.entries()) {
    if (!key.endsWith(".order")) continue;
    const name = key.slice(0, -".order".length);
    rows = rows.map((r) =>
      Array.isArray(r[name])
        ? { ...r, [name]: sortRows(r[name] as Row[], value) }
        : r,
    );
  }
  return rows;
}

/** A GET of a table: filter, sort, page, and `Content-Range` when `Prefer: count=exact`. */
export function readTable(
  rows: Row[],
  q: URLSearchParams,
  prefer: string | undefined,
): Reply {
  const sorted = filterAndSort(rows, q);
  const limit = q.has("limit") ? Number(q.get("limit")) : 1000;
  const offset = Number(q.get("offset") ?? "0");
  if (offset > 0 && offset >= sorted.length)
    return { status: 416, body: { code: "PGRST103" } };
  const page = embedOrder(sorted.slice(offset, offset + limit), q);
  const body = page.map((r) => {
    const copy: Row = { ...r };
    return copy;
  });
  if (prefer?.includes("count=exact"))
    return {
      status: page.length < sorted.length ? 206 : 200,
      headers: {
        "Content-Range":
          page.length === 0
            ? `*/${sorted.length}`
            : `${offset}-${offset + page.length - 1}/${sorted.length}`,
      },
      body,
    };
  return { status: 200, body };
}
