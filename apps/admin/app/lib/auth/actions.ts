"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { clearedCookies, sessionCookies } from "./cookies";
import { ACCESS_COOKIE, SIGN_IN_PATH } from "./constants";
import { safeNext } from "./safe-next";
import type { SignInState } from "./sign-in-state";
import { logout, passwordGrant } from "./supabase";

// A server action is a public endpoint. These two are open to non-Admins on purpose (sign in,
// and sign out from /admin-only). Any other server action must call requireAdmin().

export async function signIn(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const emailError = email ? undefined : "Enter your email";
  const passwordError = password ? undefined : "Enter your password";
  if (emailError || passwordError) return { email, emailError, passwordError };

  const result = await passwordGrant(email, password);
  if (result.kind === "invalid_credentials")
    return { email, formError: "Wrong email or password" };
  if (result.kind === "rate_limited")
    return {
      email,
      formError: "Too many attempts. Wait a minute and try again.",
    };
  if (result.kind !== "ok")
    return { email, formError: "Could not sign in. Try again." };

  const jar = await cookies();
  for (const [name, value, options] of sessionCookies(result.tokens))
    jar.set(name, value, options);
  redirect(safeNext(formData.get("next")));
}

export async function signOut(): Promise<void> {
  const jar = await cookies();
  const accessToken = jar.get(ACCESS_COOKIE)?.value;
  if (accessToken) await logout(accessToken);
  for (const [name, value, options] of clearedCookies())
    jar.set(name, value, options);
  redirect(SIGN_IN_PATH);
}
