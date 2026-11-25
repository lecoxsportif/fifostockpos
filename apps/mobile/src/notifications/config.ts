import Constants from "expo-constants";

const PLACEHOLDER_PROJECT_ID = "00000000-0000-0000-0000-000000000000";

/**
 * The EAS project id the push token is issued for, from app.config.ts (extra.eas.projectId).
 * null until the owner has set the real id (#188): the app then does not ask for the
 * notification permission at all.
 */
export function readEasProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as
    { eas?: { projectId?: unknown } } | undefined;
  const id = extra?.eas?.projectId;
  return typeof id === "string" && id !== "" && id !== PLACEHOLDER_PROJECT_ID
    ? id
    : null;
}
