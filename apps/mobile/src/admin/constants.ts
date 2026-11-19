export const ADMIN_REQUEST_TIMEOUT_MS = 10_000;
/** Next refresh after the previous one finished, while online. */
export const ADMIN_CHECK_INTERVAL_MS = 30_000;
/** Next refresh after the previous one finished, while offline. */
export const ADMIN_RETRY_MS = 5_000;
/** Rows asked for by the approvals queue (no "load more"). */
export const APPROVALS_PAGE_SIZE = 20;
/** Next approvals refresh after the previous one finished (polling, not Realtime: #165). */
export const APPROVALS_POLL_MS = 10_000;
/** Lifetime asked for a signed purchase-photo URL. */
export const PHOTO_URL_TTL_S = 300;
/** A signed photo URL younger than this is reused; older is signed again. */
export const PHOTO_URL_REUSE_S = 240;
/** Longest reject reason the screen accepts (the database has no limit). */
export const REJECT_REASON_MAX = 500;
/** Rows asked for by one page of the Admin item list. */
export const ITEMS_PAGE_SIZE = 50;
/** Longest search text the item list keeps. */
export const ITEMS_SEARCH_MAX = 100;
/** The item search is applied this long after the last keystroke. */
export const ITEMS_SEARCH_DEBOUNCE_MS = 300;
/** Longest reason the stock adjustment form accepts (the database allows the same). */
export const ADJUST_REASON_MAX = 500;
/** Depleted batches asked for per page of the batches screen. */
export const DEPLETED_PAGE_SIZE = 20;
/** Live (queued and active) batches asked for by the batches screen, no paging. */
export const LIVE_BATCH_CAP = 200;
/** Rows asked for per page of the flags inbox (Open and History each). */
export const FLAGS_PAGE_SIZE = 20;
/** Next Open-flags refresh after the previous one finished (polling, not Realtime: #165). */
export const FLAGS_POLL_MS = 10_000;
/** Longest resolution note the screen accepts (same limit as a reject reason). */
export const FLAG_NOTE_MAX = 500;
/** Rows asked for per page of the Admin shifts list. */
export const SHIFTS_PAGE_SIZE = 20;
/** Sales (and refunds) asked for per page of the Admin shift detail. */
export const SHIFT_DETAIL_PAGE_SIZE = 50;
/** Shortest password the Admin may set; the same as `minimum_password_length` in supabase/config.toml. */
export const MIN_PASSWORD_LENGTH = 8;
/** Rows asked for per page of the Admin audit list. */
export const AUDIT_PAGE_SIZE = 50;
