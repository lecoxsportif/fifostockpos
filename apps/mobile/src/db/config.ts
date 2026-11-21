import { readVariant } from "./variant";

export interface DbConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  powersyncUrl: string;
}

/**
 * Expo inlines `process.env.EXPO_PUBLIC_*` only when written out literally, so the
 * names are not looked up dynamically. An Android emulator reaches the host as 10.0.2.2.
 */
export function readConfig(variant: string = readVariant()): DbConfig {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const powersyncUrl = process.env.EXPO_PUBLIC_POWERSYNC_URL;
  if (!supabaseUrl) throw new Error("EXPO_PUBLIC_SUPABASE_URL is not set");
  if (!supabaseAnonKey)
    throw new Error("EXPO_PUBLIC_SUPABASE_ANON_KEY is not set");
  if (!powersyncUrl) throw new Error("EXPO_PUBLIC_POWERSYNC_URL is not set");
  if (variant === "preview" || variant === "production") {
    requireHttps("EXPO_PUBLIC_SUPABASE_URL", supabaseUrl, variant);
    requireHttps("EXPO_PUBLIC_POWERSYNC_URL", powersyncUrl, variant);
  }
  return { supabaseUrl, supabaseAnonKey, powersyncUrl };
}

/** Android release builds block plain HTTP, so refuse early with a readable message. */
function requireHttps(name: string, value: string, variant: string): void {
  let protocol = "";
  try {
    protocol = new URL(value).protocol;
  } catch {
    // falls through to the error below
  }
  if (protocol !== "https:")
    throw new Error(
      `${name} must be an https:// URL in a ${variant} build (plain http:// is only allowed in development)`,
    );
}
