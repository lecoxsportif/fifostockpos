import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  ACCESS_COOKIE,
  ADMIN_ONLY_PATH,
  PATH_HEADER,
  UNAVAILABLE_PATH,
} from "./constants";
import { safeNext, signInUrl } from "./safe-next";
import { fetchRole, fetchUser } from "./supabase";

export type Access =
  | { kind: "admin"; accessToken: string; email?: string }
  | { kind: "not-admin" }
  | { kind: "signed-out" }
  /** The check could not be answered: fail closed */
  | { kind: "unavailable" };

/**
 * The Admin check, once per request (React `cache`; there is no data cache in between).
 * One call to current_app_role() decides. The same token is also sent to /auth/v1/user:
 * it gives the email, and GoTrue refuses a session that was signed out, which a JWT
 * checked only by PostgREST would not notice until it expires.
 */
export const getAccess = cache(async (): Promise<Access> => {
  const accessToken = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!accessToken) return { kind: "signed-out" };
  const [role, user] = await Promise.all([
    fetchRole(accessToken),
    fetchUser(accessToken),
  ]);
  if (role === "unauthorized") return { kind: "signed-out" };
  if (role === "unavailable") return { kind: "unavailable" };
  if (user.kind === "unauthorized") return { kind: "signed-out" };
  if (role !== "admin") return { kind: "not-admin" };
  return {
    kind: "admin",
    accessToken,
    email: user.kind === "ok" ? user.email : undefined,
  };
});

export interface AdminSession {
  accessToken: string;
  email?: string;
}

/**
 * Every dashboard page and layout calls this first, and so must every server action that
 * touches dashboard data. It redirects anyone who is not an active Admin.
 */
export async function requireAdmin(): Promise<AdminSession> {
  const access = await getAccess();
  if (access.kind === "admin")
    return { accessToken: access.accessToken, email: access.email };
  if (access.kind === "not-admin") redirect(ADMIN_ONLY_PATH);
  if (access.kind === "unavailable") redirect(UNAVAILABLE_PATH);
  const path = (await headers()).get(PATH_HEADER);
  redirect(signInUrl(safeNext(path)));
}
