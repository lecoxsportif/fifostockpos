/** What the app needs from the phone's notification system (the real one is expo.ts). */
export type PermissionState = "granted" | "denied" | "undetermined";

export interface PushDevice {
  /** Creates the Android channel. Must run before the permission is asked. */
  prepare(): Promise<void>;
  getPermission(): Promise<PermissionState>;
  /** Shows the system permission prompt (when the system still allows it). */
  requestPermission(): Promise<PermissionState>;
  /** The Expo push token of this install for the given EAS project. */
  getToken(projectId: string): Promise<string>;
  /** The user tapped a notification while the app was running. Returns the unsubscribe. */
  onTap(handler: (data: Record<string, unknown>) => void): () => void;
  /** The notification whose tap launched the app, once (null if none). */
  takeLaunchTap(): Promise<Record<string, unknown> | null>;

  // Local notifications (#163). Optional so that a device (or fake) that only knows the Admin
  // push keeps working: without them nothing is scheduled.
  /** Creates the Android channel of the stale-upload reminder. */
  prepareStaleChannel?(): Promise<void>;
  /** Schedules one local notification at `at`; the same id replaces the earlier one. */
  scheduleLocal?(n: LocalNotification): Promise<void>;
  /** Cancels a scheduled local notification (nothing if there is none). */
  cancelLocal?(id: string): Promise<void>;
}

export interface LocalNotification {
  id: string;
  at: Date;
  title: string;
  body: string;
  data: Record<string, unknown>;
}
