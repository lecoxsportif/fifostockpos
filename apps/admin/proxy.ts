import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_COOKIE,
  EXPIRY_MARGIN_S,
  MSG_SERVICE_UNAVAILABLE,
  PATH_HEADER,
  REFRESH_COOKIE,
  SIGN_IN_PATH,
  UNAVAILABLE_PATH,
} from "./app/lib/auth/constants";
import {
  accessTokenExpiry,
  clearedCookies,
  sessionCookies,
  type CookieWrite,
} from "./app/lib/auth/cookies";
import { signInUrl } from "./app/lib/auth/safe-next";
import { refreshGrant } from "./app/lib/auth/supabase";

// Optimistic checks only: are there session cookies, and is the access token about to
// expire. The Admin check itself is requireAdmin(), on the server, on every request.

// /robots.txt must answer without a session (app/robots.ts)
const OPEN_PATHS = new Set([SIGN_IN_PATH, UNAVAILABLE_PATH, "/robots.txt"]);

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

function withCookies(res: NextResponse, writes: CookieWrite[]): NextResponse {
  for (const [name, value, options] of writes)
    res.cookies.set(name, value, options);
  return res;
}

function cookieHeader(request: NextRequest, writes: CookieWrite[]): string {
  const jar = new Map<string, string>();
  for (const c of request.cookies.getAll()) jar.set(c.name, c.value);
  for (const [name, value] of writes) jar.set(name, value);
  return [...jar]
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  const path = `${pathname}${search}`;
  const forwarded = new Headers(request.headers);
  // Always set here, so a visitor cannot choose it
  forwarded.set(PATH_HEADER, path);

  if (OPEN_PATHS.has(pathname))
    return NextResponse.next({ request: { headers: forwarded } });

  const toSignIn = () =>
    withCookies(
      NextResponse.redirect(new URL(signInUrl(path), request.url), 307),
      clearedCookies(),
    );

  const accessToken = request.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!accessToken && !refreshToken)
    return NextResponse.redirect(new URL(signInUrl(path), request.url), 307);

  const exp = accessToken ? accessTokenExpiry(accessToken) : undefined;
  const nowS = Math.floor(Date.now() / 1000);
  const needsRefresh =
    !accessToken || (exp !== undefined && exp - nowS <= EXPIRY_MARGIN_S);
  if (!needsRefresh)
    return NextResponse.next({ request: { headers: forwarded } });

  if (!refreshToken) return toSignIn();
  const result = await refreshGrant(refreshToken);
  if (result.kind === "rejected") return toSignIn();
  if (result.kind === "unavailable")
    return new NextResponse(MSG_SERVICE_UNAVAILABLE, {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });

  const writes = sessionCookies(result.tokens);
  // The new cookies go to this request's server components and to the browser
  forwarded.set("cookie", cookieHeader(request, writes));
  return withCookies(
    NextResponse.next({ request: { headers: forwarded } }),
    writes,
  );
}
