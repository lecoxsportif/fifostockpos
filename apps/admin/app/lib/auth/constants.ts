export const ACCESS_COOKIE = "fsp-access";
export const REFRESH_COOKIE = "fsp-refresh";
/** 7 days */
export const SESSION_MAX_AGE_S = 604800;
/** An access token that expires within this many seconds is refreshed */
export const EXPIRY_MARGIN_S = 60;
export const AUTH_TIMEOUT_MS = 10_000;
export const LOGOUT_TIMEOUT_MS = 5_000;
/** One read or write of dashboard data on the server */
export const DATA_TIMEOUT_MS = 10_000;
/** Set by proxy.ts on the forwarded request: path and query of the visitor's request */
export const PATH_HEADER = "x-fsp-path";

export const SIGN_IN_PATH = "/sign-in";
export const ADMIN_ONLY_PATH = "/admin-only";
export const UNAVAILABLE_PATH = "/unavailable";
export const DEFAULT_NEXT = "/approvals";

export const MSG_SERVICE_UNAVAILABLE =
  "Sign-in service unavailable. Try again.";
export const MSG_ACCESS_UNAVAILABLE = "Could not check your access. Try again.";
