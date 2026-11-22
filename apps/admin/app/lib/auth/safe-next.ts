import { DEFAULT_NEXT, SIGN_IN_PATH } from "./constants";

const MAX_LENGTH = 512;

function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

function isSafe(s: string): boolean {
  if (!s.startsWith("/")) return false;
  if (s[1] === "/" || s[1] === "\\") return false;
  if (s.includes("\\") || s.includes("://") || hasControl(s)) return false;
  return true;
}

/** The return-to value if it is a path on this site, otherwise the default page. */
export function safeNext(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_LENGTH)
    return DEFAULT_NEXT;
  if (!isSafe(value)) return DEFAULT_NEXT;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return DEFAULT_NEXT;
  }
  if (!isSafe(decoded)) return DEFAULT_NEXT;
  const path = decoded.split(/[?#]/)[0];
  if (path === SIGN_IN_PATH || path.startsWith(`${SIGN_IN_PATH}/`))
    return DEFAULT_NEXT;
  return value;
}

export function signInUrl(next: string): string {
  return `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}
