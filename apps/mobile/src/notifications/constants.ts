/** The Android notification channel; the Edge Function low-stock-push names the same id. */
export const LOW_STOCK_CHANNEL_ID = "low-stock";

/** The only screen a push opens: the low-stock list (#42). */
export const ALERTS_ROUTE = "/admin/stock/alerts";

/** Where the device's own push token is remembered, so sign-out can remove its server row. */
export const PUSH_TOKEN_KEY = "fifostockpos.pushToken";

export const REGISTER_PATH = "rpc/register_device_token";
export const UNREGISTER_PATH = "rpc/unregister_device_token";
