import Constants from "expo-constants";
import { resolveVariant, type AppVariant } from "../../app.config";

/** The build variant baked in by app.config.ts. Anything unreadable is development. */
export function readVariant(): AppVariant {
  const extra = Constants.expoConfig?.extra as
    { appVariant?: string } | undefined;
  return resolveVariant(extra?.appVariant);
}
