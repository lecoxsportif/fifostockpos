import { MSG_NO_ANSWER, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";

export interface ItemError {
  message: string;
  /** The session ended: the page shows its own notice and keeps what was typed. */
  session: boolean;
  /** A `23505` on a create or an edit: run the barcode lookup. */
  duplicate: boolean;
}

/**
 * Maps by `code` first, then `kind`, never by HTTP status. `save` is a create or an edit (the
 * only places where `23505` and `23514` have a special meaning).
 */
export function mapItemError(f: Fail, save: boolean): ItemError {
  const out = (message: string, session = false, duplicate = false) => ({
    message,
    session,
    duplicate,
  });
  if (f.code === "23505" && save) return out(MSG_WRONG, false, true);
  if (f.code === "23514" && save)
    return out("The values were rejected. Check them and try again");
  if (f.code === "42501" || f.kind === "forbidden")
    return out("You are not allowed to do this");
  if (f.code === "22P02") return out(MSG_WRONG);
  if (f.kind === "no_answer") return out(MSG_NO_ANSWER);
  if (f.kind === "unauthorized") return out("", true);
  return out(MSG_WRONG);
}

/** The words of a failure that has its own text; null for a plain failure (the caller says enough). */
export function failureDetail(f: Fail): string | null {
  const e = mapItemError(f, false);
  return e.message === MSG_WRONG || e.session ? null : e.message;
}

/**
 * The words of a failed merge. Every refusal changes nothing (the function is all or nothing).
 * `55000` covers an item that was merged already and a survivor that was turned off.
 */
export function mapMergeError(f: Fail): ItemError {
  const out = (message: string, session = false) => ({
    message,
    session,
    duplicate: false,
  });
  if (f.code === "42501" || f.kind === "forbidden")
    return out("You are not allowed to do this");
  if (f.code === "55000")
    return out(
      "These items cannot be merged any more: one of them was merged or turned off by someone else. Nothing was changed. Go back and open the item again.",
    );
  if (f.code === "P0002")
    return out("One of the items no longer exists. Nothing was changed.");
  if (f.code === "22023")
    return out("These items cannot be merged. Nothing was changed.");
  if (f.kind === "no_answer") return out(MSG_NO_ANSWER);
  if (f.kind === "unauthorized") return out("", true);
  return out(MSG_WRONG);
}
