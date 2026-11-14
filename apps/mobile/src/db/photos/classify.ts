/**
 * How one answer of Supabase Storage to a photo upload is treated (#140, decision 7).
 * Storage sends every error as HTTP 400 with the real code as a string in the JSON body
 * `statusCode`, so the body is read first and the HTTP status second. Auth failures are
 * decided before the 403 row: the real `403 Invalid Compact JWS` is an expired or bad
 * token, not a rejected path.
 */
export type StorageVerdict =
  | { type: "uploaded" }
  | { type: "transient" }
  | { type: "auth" }
  | { type: "permanent"; code: string; message: string };

interface Body {
  empty: boolean;
  statusCode?: string;
  error?: string;
  message?: string;
}

/** null when the text is not JSON. A JSON value that is not an object has no fields. */
function readBody(text: string): Body | null {
  if (text.trim() === "") return { empty: true };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { empty: false };
  }
  const record = value as Record<string, unknown>;
  const code = record.statusCode;
  return {
    empty: false,
    statusCode:
      typeof code === "string" || typeof code === "number"
        ? String(code)
        : undefined,
    error: typeof record.error === "string" ? record.error : undefined,
    message: typeof record.message === "string" ? record.message : undefined,
  };
}

export function classifyStorageAnswer(
  status: number,
  text: string,
): StorageVerdict {
  const body = readBody(text);
  // Not JSON (captive portal, proxy page): never count it as uploaded, never lose data.
  if (body === null) return { type: "transient" };

  const message = body.message ?? "";
  if (
    status === 401 ||
    body.statusCode === "401" ||
    body.error === "InvalidJWT" ||
    ((message.includes("JWT") || message.includes("JWS")) &&
      !message.includes("row-level security"))
  ) {
    return { type: "auth" };
  }

  if (status === 409 && (body.statusCode ?? "409") === "409") {
    return { type: "uploaded" };
  }

  const httpOk = status >= 200 && status < 300;
  if (httpOk && (body.empty || body.statusCode === undefined)) {
    return { type: "uploaded" }; // Storage answers {"Id":...,"Key":...}
  }

  // An empty body uses the HTTP status; otherwise the body code is all there is.
  const codeText = body.empty ? String(status) : body.statusCode;
  if (codeText === undefined) return { type: "transient" }; // unknown shape
  if (!/^\d{3}$/.test(codeText)) return { type: "transient" };
  const code = Number(codeText);

  if (code === 409) return { type: "uploaded" };
  if (code >= 200 && code < 300) {
    return httpOk ? { type: "uploaded" } : { type: "transient" };
  }
  if (code === 408 || code === 429 || (code >= 500 && code <= 599)) {
    return { type: "transient" };
  }
  if (code >= 400 && code <= 499) {
    return {
      type: "permanent",
      code: codeText,
      message: body.message ?? body.error ?? `HTTP ${status}`,
    };
  }
  return { type: "transient" };
}
