import { AdminApiError } from "../api";
import { MIN_PASSWORD_LENGTH } from "../constants";
import { MAX_NAME_LENGTH } from "./model";

export const GENERIC = "Something went wrong. Try again.";

export interface UserError {
  message: string;
  /** Offline or timeout: tell the connection. */
  connection: boolean;
  /** The email is taken (`create` only). */
  duplicate: boolean;
}

const BY_CODE: Record<string, string> = {
  last_admin: "The last active Admin cannot be changed",
  cannot_modify_self: "You cannot change your own role or deactivate yourself",
  not_found: "This user no longer exists",
  weak_password: `Use at least ${MIN_PASSWORD_LENGTH} characters`,
  forbidden: "You are not allowed to do this",
  invalid_name: `Use 1 to ${MAX_NAME_LENGTH} characters, without line breaks`,
};

/** Maps by the Edge Function's `code` first, then by `kind`; never by HTTP status. */
export function mapUserError(e: unknown): UserError {
  const out = (message: string, connection = false, duplicate = false) => ({
    message,
    connection,
    duplicate,
  });
  if (!(e instanceof AdminApiError)) return out(GENERIC);
  if (e.kind === "offline" || e.kind === "timeout")
    return out("No answer from the server. Try again.", true);
  if (e.code === "email_exists")
    return out("A user with this email already exists", false, true);
  if (e.code && Object.hasOwn(BY_CODE, e.code)) return out(BY_CODE[e.code]);
  if (e.kind === "forbidden") return out(BY_CODE.forbidden);
  return out(GENERIC);
}
