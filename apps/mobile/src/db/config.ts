export interface DbConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  powersyncUrl: string;
}

/**
 * Expo inlines `process.env.EXPO_PUBLIC_*` only when written out literally, so the
 * names are not looked up dynamically. An Android emulator reaches the host as 10.0.2.2.
 */
export function readConfig(): DbConfig {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const powersyncUrl = process.env.EXPO_PUBLIC_POWERSYNC_URL;
  if (!supabaseUrl) throw new Error("EXPO_PUBLIC_SUPABASE_URL is not set");
  if (!supabaseAnonKey)
    throw new Error("EXPO_PUBLIC_SUPABASE_ANON_KEY is not set");
  if (!powersyncUrl) throw new Error("EXPO_PUBLIC_POWERSYNC_URL is not set");
  return { supabaseUrl, supabaseAnonKey, powersyncUrl };
}
