import { CLIENT_TIMEOUT_MS } from "../constants";
import type { ApiResult, FailKind } from "./types";

const KINDS: readonly string[] = [
  "unauthorized",
  "forbidden",
  "no_answer",
  "server",
  "bad_response",
];

/**
 * One call to the dashboard's own endpoints (`/api/admin/...`). Never throws: a lost
 * connection, a timeout, a bad answer and a guard that redirected all come back as a failure.
 * The session cookies travel by themselves; the browser never holds a token.
 */
export async function callApi<T>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  try {
    const res = await fetch(path, {
      method,
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    });
    // The guard redirects a visitor without a session to the sign-in page
    if (res.redirected || res.status === 401)
      return { ok: false, kind: "unauthorized" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      return {
        ok: false,
        kind: res.status === 403 ? "forbidden" : "bad_response",
      };
    }
    if (res.status >= 200 && res.status < 300)
      return { ok: true, data: parsed as T };
    const f = (parsed ?? {}) as { kind?: unknown; code?: unknown };
    const kind: FailKind =
      typeof f.kind === "string" && KINDS.includes(f.kind)
        ? (f.kind as FailKind)
        : res.status === 403
          ? "forbidden"
          : "server";
    return typeof f.code === "string"
      ? { ok: false, kind, code: f.code }
      : { ok: false, kind };
  } catch {
    return { ok: false, kind: "no_answer" };
  } finally {
    clearTimeout(timer);
  }
}
