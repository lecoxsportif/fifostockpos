import { AUTH_TIMEOUT_MS, SIGN_OUT_TIMEOUT_MS } from "./constants";
import {
  AuthError,
  type AuthClient,
  type AuthErrorKind,
  type AuthTokens,
  type ProfileRow,
} from "./types";

export interface Fetcher {
  (
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    },
  ): Promise<{ status: number; text(): Promise<string> }>;
}

export interface GoTrueClientOptions {
  supabaseUrl: string;
  supabaseAnonKey: string;
  fetch?: Fetcher;
  /** Epoch ms. */
  now?: () => number;
}

type Purpose = "signIn" | "refresh" | "profile" | "logout" | "changePassword";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorCodeOf(body: unknown, field = "error_code"): string | undefined {
  if (body && typeof body === "object" && field in body) {
    const c = (body as Record<string, unknown>)[field];
    return typeof c === "string" ? c : undefined;
  }
  return undefined;
}

/** The JSON body's error_code first, then the status. */
function mapError(purpose: Purpose, status: number, text: string): AuthError {
  const code = errorCodeOf(parseJson(text));
  const err = (kind: AuthErrorKind) =>
    new AuthError(kind, `${purpose}: HTTP ${status}`);
  if (purpose === "refresh") {
    if (status === 400 || status === 401 || status === 403)
      return err("session_ended");
    if (status === 429) return err("rate_limited");
    return err("server");
  }
  if (purpose === "profile")
    return err(status === 401 ? "unauthorized" : "server");
  if (purpose === "logout") return err("server");
  if (purpose === "changePassword") {
    // The Edge Function answers { code, message }; the gateway answers 401 for a bad token.
    const fnCode = errorCodeOf(parseJson(text), "code");
    if (fnCode === "wrong_password") return err("wrong_password");
    if (fnCode === "weak_password") return err("weak_password");
    if (fnCode === "same_password") return err("same_password");
    if (status === 401) return err("unauthorized");
    if (status === 403) return err("banned");
    if (status === 429) return err("rate_limited");
    if (status === 400) return err("invalid_request");
    return err("server");
  }
  if (code === "invalid_credentials") return err("invalid_credentials");
  if (code === "user_banned") return err("banned");
  if (code === "over_request_rate_limit") return err("rate_limited");
  if (status === 429) return err("rate_limited");
  if (status === 403) return err("banned");
  if (status === 400 || status === 422) return err("invalid_request");
  return err("server");
}

/**
 * Plain `fetch` against GoTrue and PostgREST, no supabase-js. The only auth file that
 * calls fetch. The token is opaque here; nothing decodes it.
 */
export function createGoTrueClient(opts: GoTrueClientOptions): AuthClient {
  const base = opts.supabaseUrl.replace(/\/+$/, "");
  const doFetch: Fetcher =
    opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const now = opts.now ?? Date.now;

  async function request(
    purpose: Purpose,
    method: string,
    path: string,
    extra: { body?: unknown; bearer?: string; timeoutMs?: number } = {},
  ): Promise<string> {
    const headers: Record<string, string> = {
      apikey: opts.supabaseAnonKey,
      "Content-Type": "application/json",
    };
    if (extra.bearer) headers.Authorization = `Bearer ${extra.bearer}`;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject first: aborting makes a signal-aware fetch reject at once.
        reject(new AuthError("timeout", `${purpose}: timed out`));
        controller.abort();
      }, extra.timeoutMs ?? AUTH_TIMEOUT_MS);
    });
    timedOut.catch(() => undefined);
    try {
      const res = await Promise.race([
        doFetch(`${base}${path}`, {
          method,
          headers,
          body:
            extra.body === undefined ? undefined : JSON.stringify(extra.body),
          signal: controller.signal,
        }),
        timedOut,
      ]);
      const text = await Promise.race([res.text(), timedOut]);
      const ok = purpose === "logout" ? res.status === 204 : res.status === 200;
      if (!ok) throw mapError(purpose, res.status, text);
      return text;
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError("offline", `${purpose}: request failed`);
    } finally {
      clearTimeout(timer);
    }
  }

  function toTokens(text: string, fallbackEmail: string): AuthTokens {
    const b = parseJson(text) as
      | {
          access_token?: unknown;
          refresh_token?: unknown;
          expires_in?: unknown;
          expires_at?: unknown;
          user?: { id?: unknown; email?: unknown };
        }
      | undefined;
    const accessToken = b?.access_token;
    const refreshToken = b?.refresh_token;
    const userId = b?.user?.id;
    if (
      typeof accessToken !== "string" ||
      typeof refreshToken !== "string" ||
      typeof userId !== "string"
    )
      throw new AuthError("server", "unexpected token response");
    let expiresAt: number;
    if (typeof b?.expires_at === "number") expiresAt = b.expires_at;
    else if (typeof b?.expires_in === "number")
      expiresAt = Math.floor(now() / 1000) + b.expires_in;
    else throw new AuthError("server", "unexpected token response");
    const email =
      typeof b?.user?.email === "string" ? b.user.email : fallbackEmail;
    return { accessToken, refreshToken, expiresAt, userId, email };
  }

  return {
    async signInWithPassword(email, password) {
      const text = await request(
        "signIn",
        "POST",
        "/auth/v1/token?grant_type=password",
        { body: { email, password } },
      );
      return toTokens(text, email);
    },
    async refreshSession(refreshToken) {
      const text = await request(
        "refresh",
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        { body: { refresh_token: refreshToken } },
      );
      return toTokens(text, "");
    },
    async fetchProfile(accessToken, userId) {
      const text = await request(
        "profile",
        "GET",
        `/rest/v1/profiles?select=role,active&id=eq.${encodeURIComponent(userId)}`,
        { bearer: accessToken },
      );
      const rows = parseJson(text);
      if (!Array.isArray(rows)) throw new AuthError("server", "bad profile");
      if (rows.length === 0) return null;
      const row = rows[0] as { role?: unknown; active?: unknown } | null;
      if (
        !row ||
        typeof row.active !== "boolean" ||
        (row.role !== null && typeof row.role !== "string")
      )
        throw new AuthError("server", "bad profile");
      const profile: ProfileRow = { role: row.role, active: row.active };
      return profile;
    },
    async changePassword(accessToken, currentPassword, newPassword) {
      const text = await request(
        "changePassword",
        "POST",
        "/functions/v1/change-password",
        {
          bearer: accessToken,
          body: {
            current_password: currentPassword,
            new_password: newPassword,
          },
        },
      );
      const b = parseJson(text) as
        | { changed?: unknown; session?: Record<string, unknown> | null }
        | undefined;
      if (b?.changed !== true)
        throw new AuthError("server", "changePassword: unexpected answer");
      const s = b.session;
      if (
        s &&
        typeof s.access_token === "string" &&
        typeof s.refresh_token === "string" &&
        typeof s.expires_at === "number"
      )
        return {
          session: {
            accessToken: s.access_token,
            refreshToken: s.refresh_token,
            expiresAt: s.expires_at,
          },
        };
      return { session: null };
    },
    async signOut(accessToken) {
      await request("logout", "POST", "/auth/v1/logout?scope=local", {
        bearer: accessToken,
        timeoutMs: SIGN_OUT_TIMEOUT_MS,
      });
    },
  };
}
