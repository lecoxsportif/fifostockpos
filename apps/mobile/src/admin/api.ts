import type { AuthSession } from "../db";
import { AuthError } from "../auth";
import { ADMIN_REQUEST_TIMEOUT_MS } from "./constants";

export type AdminApiErrorKind =
  | "offline"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "server"
  | "bad_response";

/** The message never holds a token, a response body or a key. */
export class AdminApiError extends Error {
  readonly kind: AdminApiErrorKind;
  constructor(kind: AdminApiErrorKind, message?: string) {
    super(message ?? `Admin request failed: ${kind}`);
    this.name = "AdminApiError";
    this.kind = kind;
  }
}

export interface AdminResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface AdminRequestOptions {
  headers?: Record<string, string>;
  /** Sent as JSON with `Content-Type: application/json`. */
  body?: unknown;
}

export interface AdminApi {
  /** Resolves with a 2xx answer; every other outcome is an `AdminApiError`. */
  request(
    method: string,
    path: string,
    opts?: AdminRequestOptions,
  ): Promise<AdminResponse>;
  /** Exact row count of `table` where `filter` (a PostgREST query string). */
  count(table: string, filter: string): Promise<number>;
}

export interface RawResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type AdminFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<RawResponse>;

export interface AdminApiOptions {
  supabaseUrl: string;
  supabaseAnonKey: string;
  session: Pick<AuthSession, "getAccessToken" | "refresh">;
  fetch?: AdminFetch;
}

function codeOf(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && "code" in body) {
      const c = (body as { code: unknown }).code;
      return typeof c === "string" ? c : undefined;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

function fromAuthError(e: unknown): AdminApiError {
  if (e instanceof AuthError && e.kind === "offline")
    return new AdminApiError("offline", "Admin request failed: offline");
  if (e instanceof AuthError && e.kind === "timeout")
    return new AdminApiError("timeout", "Admin request failed: timeout");
  return new AdminApiError(
    "unauthorized",
    "Admin request failed: unauthorized",
  );
}

/** Plain `fetch` against PostgREST with the user's own token. Only file here that calls fetch. */
export function createAdminApi(opts: AdminApiOptions): AdminApi {
  const base = opts.supabaseUrl.replace(/\/+$/, "");
  const doFetch: AdminFetch =
    opts.fetch ?? ((url, init) => globalThis.fetch(url, init));

  async function token(): Promise<string> {
    try {
      return await opts.session.getAccessToken();
    } catch (e) {
      throw fromAuthError(e);
    }
  }

  /** One attempt: the status, headers and body text, or offline / timeout. */
  async function attempt(
    method: string,
    path: string,
    bearer: string,
    o: AdminRequestOptions,
  ): Promise<{
    status: number;
    headers: RawResponse["headers"];
    text: string;
  }> {
    const headers: Record<string, string> = {
      ...o.headers,
      apikey: opts.supabaseAnonKey,
      Authorization: `Bearer ${bearer}`,
    };
    if (o.body !== undefined) headers["Content-Type"] = "application/json";
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject first: aborting makes a signal-aware fetch reject at once.
        reject(new AdminApiError("timeout", "Admin request failed: timeout"));
        controller.abort();
      }, ADMIN_REQUEST_TIMEOUT_MS);
    });
    timedOut.catch(() => undefined);
    try {
      const res = await Promise.race([
        doFetch(`${base}/rest/v1/${path}`, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
          signal: controller.signal,
        }),
        timedOut,
      ]);
      const text = await Promise.race([res.text(), timedOut]);
      return { status: res.status, headers: res.headers, text };
    } catch (e) {
      if (e instanceof AdminApiError) throw e;
      throw new AdminApiError("offline", "Admin request failed: offline");
    } finally {
      clearTimeout(timer);
    }
  }

  const isAuthFailure = (status: number, text: string) => {
    if (status === 401) return true;
    if (status >= 200 && status < 300) return false;
    const code = codeOf(text);
    return code === "PGRST301" || code === "PGRST303";
  };

  async function request(
    method: string,
    path: string,
    o: AdminRequestOptions = {},
  ): Promise<AdminResponse> {
    let res = await attempt(method, path, await token(), o);
    if (isAuthFailure(res.status, res.text)) {
      try {
        await opts.session.refresh();
      } catch (e) {
        throw fromAuthError(e);
      }
      res = await attempt(method, path, await token(), o);
      if (isAuthFailure(res.status, res.text))
        throw new AdminApiError("unauthorized");
    }
    if (
      res.status === 403 ||
      (res.status >= 400 && codeOf(res.text) === "42501")
    )
      throw new AdminApiError("forbidden");
    if (res.status < 200 || res.status >= 300)
      throw new AdminApiError(
        "server",
        `Admin request failed: HTTP ${res.status}`,
      );
    const { status, headers, text } = res;
    return { status, headers, text: async () => text };
  }

  return {
    request,
    async count(table, filter) {
      const res = await request("HEAD", `${table}?${filter}&select=id`, {
        headers: { Prefer: "count=exact" },
      });
      const range = res.headers.get("Content-Range");
      const match =
        res.status === 200 || res.status === 206
          ? /^(?:\*|\d+-\d+)\/(\d+)$/.exec(range ?? "")
          : null;
      if (!match) throw new AdminApiError("bad_response");
      return Number(match[1]);
    },
  };
}
