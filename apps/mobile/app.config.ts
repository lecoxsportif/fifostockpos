import type { ExpoConfig } from "expo/config";

/**
 * PLACEHOLDER: the owner replaces the id with the real EAS project id after `eas init`
 * (#188). The id is not a secret. Until then no update can be downloaded.
 */
export const UPDATES_URL =
  "https://u.expo.dev/00000000-0000-0000-0000-000000000000";

/** The id at the end of UPDATES_URL: the EAS project id push tokens are issued for (#61). */
export const EAS_PROJECT_ID = UPDATES_URL.slice(
  UPDATES_URL.lastIndexOf("/") + 1,
);

export type AppVariant = "development" | "preview" | "production";

const VARIANTS: Record<AppVariant, { name: string; id: string }> = {
  production: { name: "FIFO Stock & POS", id: "com.fifostockpos.mobile" },
  preview: {
    name: "FIFO Stock & POS (Preview)",
    id: "com.fifostockpos.mobile.preview",
  },
  development: {
    name: "FIFO Stock & POS (Dev)",
    id: "com.fifostockpos.mobile.dev",
  },
};

/** Unset or unknown values give development, so production can never be picked by accident. */
export function resolveVariant(value: string | undefined): AppVariant {
  return value === "production" || value === "preview" ? value : "development";
}

export function buildConfig(value: string | undefined): ExpoConfig {
  const appVariant = resolveVariant(value);
  const { name, id } = VARIANTS[appVariant];
  return {
    name,
    slug: "fifostockpos",
    version: "0.0.0",
    scheme: "fifostockpos",
    orientation: "portrait",
    plugins: [
      "expo-router",
      "expo-secure-store",
      // Low-stock push (#61). Needs a new native build; an OTA update cannot add it. The
      // Android notification channel is created in code (src/notifications/expo.ts).
      ["expo-notifications", { defaultChannel: "low-stock" }],
      [
        "expo-camera",
        {
          cameraPermission:
            "Allow FIFO Stock & POS to use the camera to scan barcodes and take purchase photos",
          microphonePermission: false,
          recordAudioAndroid: false,
        },
      ],
      [
        "expo-location",
        {
          locationWhenInUsePermission:
            "Allow FIFO Stock & POS to record where a purchase photo was taken",
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          motionUsagePermission: false,
          isIosBackgroundLocationEnabled: false,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: false,
        },
      ],
    ],
    android: {
      package: id,
      // The Firebase file for FCM (#61). Never committed: EAS provides it as a file environment
      // variable (_docs/push-notifications.md). Unset, the key is left out and the build works
      // without push.
      ...(process.env.GOOGLE_SERVICES_JSON
        ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON }
        : {}),
    },
    ios: { bundleIdentifier: id },
    // Read at runtime through expo-constants (src/db/variant.ts).
    extra: { appVariant, eas: { projectId: EAS_PROJECT_ID } },
    // An update only reaches builds of the same app version.
    runtimeVersion: { policy: "appVersion" },
    updates: { url: UPDATES_URL },
  };
}

export default (): ExpoConfig => buildConfig(process.env.APP_VARIANT);
