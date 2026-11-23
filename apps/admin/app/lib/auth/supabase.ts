import { getEnv } from "../env";
import {
  AUTH_TIMEOUT_MS,
  DATA_TIMEOUT_MS,
  LOGOUT_TIMEOUT_MS,
} from "./constants";
import type { SessionTokens } from "./cookies";

// Plain `fetch` against GoTrue and PostgREST. The only file that calls fetch.

interface Reply {
  status: number;
  text: string;
  /** The `Content-Range` header, when there is one */
  contentRange: string | null;
}

/** No answer: network error or timeout. Never an HTTP status. */
class Unreachable extends Error {}

async function call(
  method: string,
  path: string,
  opts: {
    bearer?: string;
    body?: unknown;
    timeoutMs?: number;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const { url, anonKey } = getEnv();
  const headers: Record<string, string> = {
    ...opts.headers,
    apikey: anonKey,
    "Content-Type": "application/json",
  };
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Unreachable("timeout"));
      controller.abort();
    }, opts.timeoutMs ?? AUTH_TIMEOUT_MS);
  });
  timedOut.catch(() => undefined);
  try {
    const res = await Promise.race([
      fetch(`${url}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
        signal: controller.signal,
      }),
      timedOut,
    ]);
    const text = await Promise.race([res.text(), timedOut]);
    return {
      status: res.status,
      text,
      contentRange: res.headers?.get("Content-Range") ?? null,
    };
  } catch {
    throw new Unreachable("request failed");
  } finally {
    clearTimeout(timer);
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function tokensOf(text: string): SessionTokens | undefined {
  const b = parse(text) as
    { access_token?: unknown; refresh_token?: unknown } | undefined;
  if (
    typeof b?.access_token === "string" &&
    typeof b.refresh_token === "string"
  )
    return { accessToken: b.access_token, refreshToken: b.refresh_token };
  return undefined;
}

export type SignInResult =
  | { kind: "ok"; tokens: SessionTokens }
  | { kind: "invalid_credentials" | "rate_limited" | "unavailable" };

export async function passwordGrant(
  email: string,
  password: string,
): Promise<SignInResult> {
  let r: Reply;
  try {
    r = await call("POST", "/auth/v1/token?grant_type=password", {
      body: { email, password },
    });
  } catch {
    return { kind: "unavailable" };
  }
  if (r.status === 200) {
    const tokens = tokensOf(r.text);
    return tokens ? { kind: "ok", tokens } : { kind: "unavailable" };
  }
  if (r.status === 429) return { kind: "rate_limited" };
  if (r.status === 400 || r.status === 422)
    return { kind: "invalid_credentials" };
  return { kind: "unavailable" };
}

export type RefreshResult =
  | { kind: "ok"; tokens: SessionTokens }
  /** GoTrue refused the refresh token (400, 401, 403): the session is over */
  | { kind: "rejected" }
  /** 5xx, 429, timeout, network: the session may still be good */
  | { kind: "unavailable" };

export async function refreshGrant(
  refreshToken: string,
): Promise<RefreshResult> {
  let r: Reply;
  try {
    r = await call("POST", "/auth/v1/token?grant_type=refresh_token", {
      body: { refresh_token: refreshToken },
    });
  } catch {
    return { kind: "unavailable" };
  }
  if (r.status === 200) {
    const tokens = tokensOf(r.text);
    return tokens ? { kind: "ok", tokens } : { kind: "unavailable" };
  }
  if (r.status === 400 || r.status === 401 || r.status === 403)
    return { kind: "rejected" };
  return { kind: "unavailable" };
}

/** Best effort: a failure or a timeout is ignored by the caller. */
export async function logout(accessToken: string): Promise<void> {
  try {
    await call("POST", "/auth/v1/logout?scope=local", {
      bearer: accessToken,
      timeoutMs: LOGOUT_TIMEOUT_MS,
    });
  } catch {
    // the cookies are removed anyway
  }
}

export type RoleResult = "admin" | "other" | "unauthorized" | "unavailable";

/** The Admin check: current_app_role() with the user's own token. */
export async function fetchRole(accessToken: string): Promise<RoleResult> {
  let r: Reply;
  try {
    r = await call("POST", "/rest/v1/rpc/current_app_role", {
      bearer: accessToken,
      body: {},
    });
  } catch {
    return "unavailable";
  }
  if (r.status === 401) return "unauthorized";
  if (r.status !== 200) return "unavailable";
  const role = parse(r.text);
  if (role === "admin") return "admin";
  if (role === null || typeof role === "string") return "other";
  return "unavailable";
}

export type UserResult =
  | { kind: "ok"; email?: string }
  /** The token or its session is no longer valid (401, 403) */
  | { kind: "unauthorized" }
  | { kind: "unavailable" };

export async function fetchUser(accessToken: string): Promise<UserResult> {
  let r: Reply;
  try {
    r = await call("GET", "/auth/v1/user", { bearer: accessToken });
  } catch {
    return { kind: "unavailable" };
  }
  if (r.status === 401 || r.status === 403) return { kind: "unauthorized" };
  if (r.status !== 200) return { kind: "unavailable" };
  const email = (parse(r.text) as { email?: unknown } | undefined)?.email;
  return { kind: "ok", email: typeof email === "string" ? email : undefined };
}

/** Reads and writes for the Admin dashboard: the user's own token and the anon key, nothing else. */
export interface DataReply {
  status: number;
  text: string;
  contentRange: string | null;
}

/** `null`: no answer (network error or timeout). */
export async function restCall(
  accessToken: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<DataReply | null> {
  try {
    return await call(method, `/rest/v1/${path}`, {
      bearer: accessToken,
      body: opts.body,
      headers: opts.headers,
      timeoutMs: DATA_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
}

/** Posts to an Edge Function with the user's own token and the anon key. `null`: no answer. */
export async function functionCall(
  accessToken: string,
  name: string,
  body: unknown,
): Promise<DataReply | null> {
  try {
    return await call("POST", `/functions/v1/${encodeURIComponent(name)}`, {
      bearer: accessToken,
      body,
      timeoutMs: DATA_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
}

/** Signs a Storage object (POST object/sign). `null`: no answer. */
export async function storageSignCall(
  accessToken: string,
  bucket: string,
  path: string,
  expiresInSeconds: number,
): Promise<DataReply | null> {
  try {
    return await call(
      "POST",
      `/storage/v1/object/sign/${bucket}/${encodeSegments(path)}`,
      {
        bearer: accessToken,
        body: { expiresIn: expiresInSeconds },
        timeoutMs: DATA_TIMEOUT_MS,
      },
    );
  } catch {
    return null;
  }
}

export const encodeSegments = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

/** The base URL a signed Storage path is relative to. */
export const storageBase = () => `${getEnv().url}/storage/v1`;
