import { LOW_STOCK_CHANNEL_ID } from "./constants";
import type { PermissionState, PushDevice } from "./device";

/**
 * The only file that imports expo-notifications. It is loaded on first use (runtime.ts) because
 * the native module is not available in Jest. Cannot be exercised without a development or
 * preview build on a real Android device (see _docs/push-notifications.md).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Notifications: typeof import("expo-notifications") = require("expo-notifications");

function stateOf(status: string): PermissionState {
  return status === "granted"
    ? "granted"
    : status === "denied"
      ? "denied"
      : "undetermined";
}

function dataOf(
  response: import("expo-notifications").NotificationResponse | null,
): Record<string, unknown> | null {
  const data = response?.notification.request.content.data;
  return data && typeof data === "object" ? data : null;
}

let handlerSet = false;

export function createExpoPushDevice(): PushDevice {
  if (!handlerSet) {
    handlerSet = true;
    // A push that arrives while the app is open still shows as a banner.
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
  }
  return {
    async prepare() {
      await Notifications.setNotificationChannelAsync(LOW_STOCK_CHANNEL_ID, {
        name: "Low stock",
        importance: Notifications.AndroidImportance.HIGH,
      });
    },
    async getPermission() {
      return stateOf((await Notifications.getPermissionsAsync()).status);
    },
    async requestPermission() {
      return stateOf((await Notifications.requestPermissionsAsync()).status);
    },
    async getToken(projectId) {
      return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    },
    onTap(handler) {
      const sub = Notifications.addNotificationResponseReceivedListener(
        (response) => {
          const data = dataOf(response);
          if (data) handler(data);
        },
      );
      return () => sub.remove();
    },
    async takeLaunchTap() {
      const response = await Notifications.getLastNotificationResponseAsync();
      const data = dataOf(response);
      // Forget it, or every later launch would open the screen again.
      if (response) Notifications.clearLastNotificationResponse();
      return data;
    },
  };
}
