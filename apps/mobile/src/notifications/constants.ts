/** The Android notification channel; the Edge Function low-stock-push names the same id. */
export const LOW_STOCK_CHANNEL_ID = "low-stock";

/** The only screen a push opens: the low-stock list (#42). */
export const ALERTS_ROUTE = "/admin/stock/alerts";

/** Where the device's own push token is remembered, so sign-out can remove its server row. */
export const PUSH_TOKEN_KEY = "fifostockpos.pushToken";

export const REGISTER_PATH = "rpc/register_device_token";
export const UNREGISTER_PATH = "rpc/unregister_device_token";

/** The stale-upload reminder (#163): a local notification, scheduled on the phone. */
export const STALE_NOTIFICATION_ID = "sync-stale";
export const STALE_CHANNEL_ID = "sync-stale";
export const STALE_CHANNEL_NAME = "Upload reminders";
/** The only screen the stale-upload notification opens (#35). */
export const SYNC_ROUTE = "/sync-status";
/** Never earlier than the in-app warning: due time plus this. */
export const STALE_GRACE_MS = 1000;
/** The earliest a notification may fire after it is scheduled. */
export const STALE_MIN_DELAY_MS = 60000;
