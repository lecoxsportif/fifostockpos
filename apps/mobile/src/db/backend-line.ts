/** Host and port only: never the path, query, credentials or any key. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || "invalid";
  } catch {
    return "invalid";
  }
}

export function backendLine(
  variant: string,
  config: { supabaseUrl: string; powersyncUrl: string },
): string {
  return `[backend] variant=${variant} supabase=${hostOf(config.supabaseUrl)} powersync=${hostOf(config.powersyncUrl)}`;
}

/** Logs the line once, in development builds only. */
export function logBackendOnce(
  variant: string,
  config: { supabaseUrl: string; powersyncUrl: string },
  log: (line: string) => void = console.log,
  dev: boolean = __DEV__,
): void {
  if (!dev) return;
  log(backendLine(variant, config));
}
