"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { MSG_SESSION_ENDED } from "../constants";
import { requireAdmin } from "./access";
import { clearedCookies, sessionCookies } from "./cookies";
import { ACCESS_COOKIE, SIGN_IN_PATH } from "./constants";
import {
  PASSWORD_MSG,
  checkPasswords,
  type ChangePasswordState,
} from "./password-change";
import { safeNext } from "./safe-next";
import type { SignInState } from "./sign-in-state";
import { functionCall, logout, passwordGrant } from "./supabase";

// A server action is a public endpoint. signIn and signOut are open to non-Admins on purpose
// (sign in, and sign out from /admin-only). Any other server action must call requireAdmin().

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

/**
 * The signed-in Admin changes their own password (#71). The server step is the Edge Function
 * change-password: it checks the current password, applies the new one for the user in the
 * token, ends every other session and answers with a fresh session, whose tokens replace the
 * cookies so this browser stays signed in. Neither password is returned, stored or logged.
 */
export async function changePassword(
  _previous: ChangePasswordState,
  formData: FormData,
): Promise<ChangePasswordState> {
  const { accessToken } = await requireAdmin();
  const field = (name: string) => {
    const v = formData.get(name);
    return typeof v === "string" ? v : "";
  };
  const current = field("current_password");
  const next = field("new_password");
  const checked = checkPasswords(current, next, field("repeat_password"));
  if (checked.currentError || checked.newError || checked.repeatError)
    return checked;

  const reply = await functionCall(accessToken, "change-password", {
    current_password: current,
    new_password: next,
  });
  if (reply === null) return { formError: PASSWORD_MSG.failed };
  if (reply.status === 401) return { formError: MSG_SESSION_ENDED };
  let body: unknown;
  try {
    body = JSON.parse(reply.text);
  } catch {
    body = undefined;
  }
  const code = (body as { code?: unknown } | undefined)?.code;
  if (reply.status !== 200) {
    if (code === "wrong_password")
      return { currentError: PASSWORD_MSG.wrongCurrent };
    if (code === "weak_password") return { newError: PASSWORD_MSG.tooShort };
    if (code === "same_password") return { newError: PASSWORD_MSG.same };
    if (reply.status === 429)
      return { formError: "Too many attempts. Wait a minute and try again." };
    return { formError: PASSWORD_MSG.failed };
  }
  const answer = body as
    { changed?: unknown; session?: Record<string, unknown> | null } | undefined;
  if (answer?.changed !== true) return { formError: PASSWORD_MSG.failed };
  // Every other session of this Admin is over; this browser takes the fresh one. Without a
  // fresh session the cookies it has are still good.
  const session = answer.session;
  if (
    session &&
    typeof session.access_token === "string" &&
    typeof session.refresh_token === "string"
  ) {
    const jar = await cookies();
    for (const [name, value, options] of sessionCookies({
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
    }))
      jar.set(name, value, options);
  }
  return { done: true };
}
