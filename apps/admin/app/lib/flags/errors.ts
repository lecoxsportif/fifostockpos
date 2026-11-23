import { MSG_NO_ANSWER, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";

export type ResolveOutcome =
  /** Someone else got there first, or the flag is gone: say so and reload. */
  | { kind: "reload"; message: string }
  /** The note was refused: shown at the note field. */
  | { kind: "note"; message: string }
  /** No longer an active Admin: no retry. */
  | { kind: "denied"; message: string }
  /** No answer: the form keeps its note. */
  | { kind: "connection"; message: string }
  /** The session ended: the page shows its own message. */
  | { kind: "session"; message: string }
  | { kind: "other"; message: string };

/** Maps by `code` first, then `kind`, never by HTTP status (`P0002` and `55000` are HTTP 500). */
export function mapResolveError(f: Fail): ResolveOutcome {
  if (f.code === "55000")
    return {
      kind: "reload",
      message: "Another admin already resolved this flag",
    };
  if (f.code === "P0002")
    return { kind: "reload", message: "This flag no longer exists" };
  if (f.code === "22023")
    return { kind: "note", message: "A note is required" };
  if (f.code === "42501" || f.kind === "forbidden")
    return {
      kind: "denied",
      message: "You no longer have access to resolve flags",
    };
  if (f.kind === "no_answer")
    return { kind: "connection", message: MSG_NO_ANSWER };
  if (f.kind === "unauthorized") return { kind: "session", message: "" };
  return { kind: "other", message: MSG_WRONG };
}
