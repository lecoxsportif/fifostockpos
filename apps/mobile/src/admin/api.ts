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
  /** HTTP status of the answer; undefined when no answer arrived. */
  readonly status: number | undefined;
  /**
   * `request()`: the body `code` (SQLSTATE or `PGRST...`). `signStoragePath`:
   * the Storage body `statusCode`. Callers map by this, never by `status`.
   */
  readonly code: string | undefined;
  constructor(
    kind: AdminApiErrorKind,
    message?: string,
    detail: { status?: number; code?: string } = {},
  ) {
    super(message ?? `Admin request failed: ${kind}`);
    this.name = "AdminApiError";
    this.kind = kind;
    this.status = detail.status;
    this.code = detail.code;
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
  /**
   * POST of `body` as JSON to the Edge Function `name` with the user's own token. Resolves with
   * a 2xx answer. Every other outcome is an `AdminApiError`: `code` is the `code` of the JSON
   * error body, `kind` is `forbidden` for 403, `unauthorized` after a failed refresh, `server`
   * otherwise.
   */
  invokeFunction(name: string, body: unknown): Promise<AdminResponse>;
  /** Exact row count of `table` where `filter` (a PostgREST query string). */
  count(table: string, filter: string): Promise<number>;
  /**
   * Absolute, short-lived URL of a private Storage object (fetching it needs
   * no auth header). Never log it. `expiresInSeconds` must be a whole number
   * of at least 1, else a plain `Error` is thrown before any request.
   */
  signStoragePath(
    bucket: string,
    path: string,
    expiresInSeconds: number,
  ): Promise<string>;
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

function fieldOf(text: string, field: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && field in body) {
      const c = (body as Record<string, unknown>)[field];
      return typeof c === "string" ? c : undefined;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

const codeOf = (text: string) => fieldOf(text, "code");

const encodeSegments = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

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

/** Plain `fetch` against PostgREST and Storage with the user's own token. Only file here that calls fetch. */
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
    url: string,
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
        doFetch(url, {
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

  type Attempt = Awaited<ReturnType<typeof attempt>>;

  const isRestAuthFailure = (status: number, text: string) => {
    if (status === 401) return true;
    if (status >= 200 && status < 300) return false;
    const code = codeOf(text);
    return code === "PGRST301" || code === "PGRST303";
  };

  /** Storage reports an expired or invalid token as statusCode "403" (or "401"). */
  const isStorageAuthFailure = (status: number, text: string) => {
    if (status === 401) return true;
    if (status >= 200 && status < 300) return false;
    const code = fieldOf(text, "statusCode");
    return code === "403" || code === "401";
  };

  /** The shared flow: attempt, then one refresh and retry on an auth failure. */
  async function send(
    method: string,
    url: string,
    o: AdminRequestOptions,
    isAuthFailure: (status: number, text: string) => boolean,
    codeField: string,
  ): Promise<Attempt> {
    let res = await attempt(method, url, await token(), o);
    if (isAuthFailure(res.status, res.text)) {
      try {
        await opts.session.refresh();
      } catch (e) {
        throw fromAuthError(e);
      }
      res = await attempt(method, url, await token(), o);
      if (isAuthFailure(res.status, res.text))
        throw new AdminApiError("unauthorized", undefined, {
          status: res.status,
          code: fieldOf(res.text, codeField),
        });
    }
    return res;
  }

  async function request(
    method: string,
    path: string,
    o: AdminRequestOptions = {},
  ): Promise<AdminResponse> {
    const res = await send(
      method,
      `${base}/rest/v1/${path}`,
      o,
      isRestAuthFailure,
      "code",
    );
    const code = codeOf(res.text);
    if (res.status === 403 || (res.status >= 400 && code === "42501"))
      throw new AdminApiError("forbidden", undefined, {
        status: res.status,
        code,
      });
    if (res.status < 200 || res.status >= 300)
      throw new AdminApiError(
        "server",
        `Admin request failed: HTTP ${res.status}`,
        { status: res.status, code },
      );
    const { status, headers, text } = res;
    return { status, headers, text: async () => text };
  }

  /** Edge Functions answer errors as `{ code, message }`; 401 means the token is not accepted. */
  async function invokeFunction(
    name: string,
    body: unknown,
  ): Promise<AdminResponse> {
    const res = await send(
      "POST",
      `${base}/functions/v1/${encodeURIComponent(name)}`,
      { body },
      (status) => status === 401,
      "code",
    );
    const code = codeOf(res.text);
    if (res.status === 403)
      throw new AdminApiError("forbidden", undefined, {
        status: res.status,
        code,
      });
    if (res.status < 200 || res.status >= 300)
      throw new AdminApiError(
        "server",
        `Admin request failed: HTTP ${res.status}`,
        { status: res.status, code },
      );
    const { status, headers, text } = res;
    return { status, headers, text: async () => text };
  }

  async function signStoragePath(
    bucket: string,
    path: string,
    expiresInSeconds: number,
  ): Promise<string> {
    if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1)
      throw new Error("expiresInSeconds must be a whole number of at least 1");
    const prefix = `${base}/storage/v1`;
    const res = await send(
      "POST",
      `${prefix}/object/sign/${bucket}/${encodeSegments(path)}`,
      { body: { expiresIn: expiresInSeconds } },
      isStorageAuthFailure,
      "statusCode",
    );
    if (res.status < 200 || res.status >= 300)
      throw new AdminApiError(
        "server",
        `Admin request failed: HTTP ${res.status}`,
        { status: res.status, code: fieldOf(res.text, "statusCode") },
      );
    const signed = fieldOf(res.text, "signedURL");
    if (signed === undefined || !signed.startsWith("/"))
      throw new AdminApiError("bad_response", undefined, {
        status: res.status,
      });
    const q = signed.indexOf("?");
    const rawPath = q === -1 ? signed : signed.slice(0, q);
    const query = q === -1 ? "" : signed.slice(q);
    // The server returns the path decoded; the query (the token) is untouched.
    return `${prefix}${encodeSegments(rawPath)}${query}`;
  }

  return {
    request,
    invokeFunction,
    signStoragePath,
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
