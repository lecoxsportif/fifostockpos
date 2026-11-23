import { MIN_PASSWORD_LENGTH, MSG_NO_ANSWER, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";

export interface UserError {
  message: string;
  /** No answer: the call may have worked; the form stays as it was. */
  noAnswer: boolean;
  /** The session ended: the page shows its own notice and keeps everything. */
  session: boolean;
  /** The email is taken (`create` only). */
  duplicate: boolean;
}

const BY_CODE: Record<string, string> = {
  last_admin: "The last active Admin cannot be changed",
  cannot_modify_self: "You cannot change your own role or deactivate yourself",
  not_found: "This user no longer exists",
  weak_password: `Use at least ${MIN_PASSWORD_LENGTH} characters`,
  forbidden: "You are not allowed to do this",
};

/** Maps by the Edge Function's `code` first, then by `kind`; never by HTTP status. */
export function mapUserError(f: Fail): UserError {
  const out = (
    message: string,
    flags: Partial<Omit<UserError, "message">> = {},
  ): UserError => ({
    message,
    noAnswer: false,
    session: false,
    duplicate: false,
    ...flags,
  });
  if (f.kind === "no_answer") return out(MSG_NO_ANSWER, { noAnswer: true });
  if (f.kind === "unauthorized") return out("", { session: true });
  if (f.code === "email_exists")
    return out("A user with this email already exists", { duplicate: true });
  if (f.code && Object.hasOwn(BY_CODE, f.code)) return out(BY_CODE[f.code]!);
  if (f.kind === "forbidden") return out(BY_CODE.forbidden!);
  return out(MSG_WRONG);
}
