/**
 * How an answer from PostgREST is treated. The body (`code`, `message`) is read first;
 * the HTTP status is used only when there is no body code, because PostgREST maps some
 * Postgres errors to unexpected statuses (class 55 to 500, for example).
 */
export type Verdict = "success" | "transient" | "permanent";

export type RequestKind = "insert" | "shift_insert" | "close_shift";

export interface ParsedBody {
  code?: string;
  message?: string;
}

export function parseBody(text: string): ParsedBody | null {
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return {};
    }
    const record = value as Record<string, unknown>;
    return {
      code: typeof record.code === "string" ? record.code : undefined,
      message: typeof record.message === "string" ? record.message : undefined,
    };
  } catch {
    return null;
  }
}

export function isAuthFailure(status: number, code?: string): boolean {
  return status === 401 || code === "PGRST301" || code === "PGRST303";
}

const TRANSIENT_CODES = new Set([
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003",
  "40001", // serialization failure (FIFO allocation locks)
  "40P01", // deadlock
  "55P03", // lock not available
  "XX000",
]);
const TRANSIENT_CLASSES = ["08", "53", "57", "58"];
const PERMANENT_CLASSES = ["22", "23", "42"];

function classifyByCode(code: string): Verdict | null {
  if (TRANSIENT_CODES.has(code)) return "transient";
  if (TRANSIENT_CLASSES.some((c) => code.startsWith(c))) return "transient";
  if (PERMANENT_CLASSES.some((c) => code.startsWith(c))) return "permanent";
  if (code.startsWith("55")) return "permanent";
  if (code.startsWith("P0")) return "permanent"; // P0001, P0002 (raise exception)
  return null;
}

/** Classifies one answer. The caller handles authentication failures first. */
export function classifyResponse(
  kind: RequestKind,
  status: number,
  text: string,
): Verdict {
  if (status >= 200 && status < 300) return "success";
  const body = parseBody(text);
  // Not JSON: never lose data on a guess.
  if (body === null) return "transient";

  if (
    kind === "shift_insert" &&
    status === 409 &&
    body.code === "23505" &&
    (body.message ?? "").includes("shifts_pkey")
  ) {
    return "success";
  }
  if (kind === "close_shift" && body.code === "55000") return "success";

  if (body.code !== undefined) {
    const byCode = classifyByCode(body.code);
    if (byCode !== null) return byCode;
  }
  if (status === 408 || status === 429) return "transient";
  if (status >= 500) return "transient";
  if (status >= 400) return "permanent";
  return "transient";
}
