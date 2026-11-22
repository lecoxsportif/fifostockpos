/** The only file that reads the environment. The app needs the URL and the anon key, nothing else. */
export interface SupabaseEnv {
  url: string;
  anonKey: string;
}

function required(name: string, value: string | undefined): string {
  const v = value?.trim();
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function getEnv(): SupabaseEnv {
  // Literal property reads, so Next can see them
  const url = required(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
  const anonKey = required(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
  return { url: url.replace(/\/+$/, ""), anonKey };
}
