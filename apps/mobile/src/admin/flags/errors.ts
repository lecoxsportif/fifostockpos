import { AdminApiError } from "../api";
import { GENERIC } from "../items/errors";

export type ResolveOutcome =
  /** Someone else got there first, or the flag is gone: say so and reload. */
  | { kind: "reload"; message: string }
  /** The note was refused: shown at the note field. */
  | { kind: "note"; message: string }
  /** No longer an active Admin: no retry. */
  | { kind: "denied"; message: string }
  /** Offline or timeout: the form keeps its note. */
  | { kind: "connection"; message: string }
  | { kind: "other"; message: string };

/** Maps by `.code` first, then `.kind`, never by HTTP status (`P0002` and `55000` are HTTP 500). */
export function mapResolveError(e: unknown): ResolveOutcome {
  if (!(e instanceof AdminApiError)) return { kind: "other", message: GENERIC };
  if (e.code === "55000")
    return {
      kind: "reload",
      message: "Another admin already resolved this flag",
    };
  if (e.code === "P0002")
    return { kind: "reload", message: "This flag no longer exists" };
  if (e.code === "22023")
    return { kind: "note", message: "A note is required" };
  if (e.code === "42501" || e.kind === "forbidden")
    return {
      kind: "denied",
      message: "You no longer have access to resolve flags",
    };
  if (e.kind === "offline" || e.kind === "timeout")
    return {
      kind: "connection",
      message: "No answer from the server. Try again.",
    };
  if (e.kind === "unauthorized")
    return {
      kind: "other",
      message: "Your session ended. Sign out and sign in again.",
    };
  return { kind: "other", message: GENERIC };
}
