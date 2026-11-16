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
