import { ACCESS_COOKIE, REFRESH_COOKIE, SESSION_MAX_AGE_S } from "./constants";

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

export interface CookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean;
  maxAge: number;
}

export type CookieWrite = [name: string, value: string, options: CookieOptions];

export function sessionCookieOptions(
  maxAge = SESSION_MAX_AGE_S,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge,
  };
}

/** The two cookies to write. */
export function sessionCookies(t: SessionTokens): CookieWrite[] {
  return [
    [ACCESS_COOKIE, t.accessToken, sessionCookieOptions()],
    [REFRESH_COOKIE, t.refreshToken, sessionCookieOptions()],
  ];
}

/** The two cookies to remove (Max-Age=0). */
export function clearedCookies(): CookieWrite[] {
  return [ACCESS_COOKIE, REFRESH_COOKIE].map((name): CookieWrite => [
    name,
    "",
    sessionCookieOptions(0),
  ]);
}

/**
 * The `exp` claim (epoch seconds) of a JWT, read WITHOUT verifying it. Only used to decide
 * when to refresh; never to decide access.
 */
export function accessTokenExpiry(token: string): number | undefined {
  const part = token.split(".")[1];
  if (!part) return undefined;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const exp = (JSON.parse(atob(padded)) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp : undefined;
  } catch {
    return undefined;
  }
}
