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
}
