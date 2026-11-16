import { AdminApiError } from "../api";

export const GENERIC = "Something went wrong. Try again.";

export interface ItemError {
  message: string;
  /** Offline or timeout: tell the connection. */
  connection: boolean;
  /** A `23505` on a create or an edit: run the barcode lookup. */
  duplicate: boolean;
}

/**
 * Maps by `.code` first, then `.kind`, never by HTTP status. `save` is a create or an edit
 * (the only places where `23505` and `23514` have a special meaning).
 */
export function mapItemError(e: unknown, save: boolean): ItemError {
  const out = (message: string, connection = false, duplicate = false) => ({
    message,
    connection,
    duplicate,
  });
  if (!(e instanceof AdminApiError)) return out(GENERIC);
  if (e.code === "23505" && save) return out(GENERIC, false, true);
  if (e.code === "23514" && save)
    return out("The values were rejected. Check them and try again");
  if (e.code === "42501" || e.kind === "forbidden")
    return out("You are not allowed to do this");
  if (e.code === "22P02") return out(GENERIC);
  if (e.kind === "offline" || e.kind === "timeout")
    return out("No answer from the server. Try again.", true);
  if (e.kind === "unauthorized")
    return out("Your session ended. Sign out and sign in again.");
  return out(GENERIC);
}

/** The words of a failure that has its own text; null for a plain failure (the caller says enough). */
export function failureDetail(e: unknown): string | null {
  const m = mapItemError(e, false).message;
  return m === GENERIC ? null : m;
}
