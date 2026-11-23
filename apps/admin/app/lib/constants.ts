/** Rows asked for by the approvals queue (no "load more"). */
export const APPROVALS_PAGE_SIZE = 20;
/** Next approvals refresh after the previous one finished (polling, not Realtime: #165). */
export const APPROVALS_POLL_MS = 10_000;
/** Rows asked for per page of the flags list (Open and History each). */
export const FLAGS_PAGE_SIZE = 20;
/** Next flags refresh after the previous one finished (polling, not Realtime: #165). */
export const FLAGS_POLL_MS = 10_000;
/** Lifetime asked for a signed purchase-photo URL. */
export const PHOTO_URL_TTL_S = 300;
/** A signed photo URL younger than this is reused; older is signed again. */
export const PHOTO_URL_REUSE_S = 240;
/** Longest reject reason the page accepts (the database has no limit). */
export const REJECT_REASON_MAX = 500;
/** Longest resolution note the page accepts. */
export const FLAG_NOTE_MAX = 500;
/** The browser gives up on a data request after this long (the server's own limit is shorter). */
export const CLIENT_TIMEOUT_MS = 15_000;

/** Rows per page of every list table (Items, Batches, Shifts, Users, Audit). */
export const TABLE_PAGE_SIZE = 25;
/** Longest search text a table keeps. */
export const TABLE_SEARCH_MAX = 100;
/** A table search is applied this long after the last keystroke. */
export const TABLE_SEARCH_DEBOUNCE_MS = 300;
/** Longest reason the stock adjustment form accepts (the database allows the same). */
export const ADJUST_REASON_MAX = 500;
/** Shortest password the Admin may set; the same as `minimum_password_length` in supabase/config.toml. */
export const MIN_PASSWORD_LENGTH = 8;
/** The `admin-users` function answers with at most this many users (follow-up #196). */
export const USERS_CAP = 200;

export const MSG_WRONG = "Something went wrong. Try again.";
export const MSG_NO_ANSWER = "No answer from the server. Try again.";
export const MSG_SESSION_ENDED = "Your session ended. Sign in again.";
