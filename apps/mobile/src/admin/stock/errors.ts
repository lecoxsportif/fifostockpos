import { AdminApiError } from "../api";
import { GENERIC } from "../items/errors";

export type AdjustOutcome =
  /** The form keeps its text. */
  | "keep"
  /** The form closes and the lists reload. */
  | "close"
  /** The form goes back to the fields and the lists reload. */
  | "fields"
  /** No answer: the call may have worked. */
  | "unknown";

export interface AdjustError {
  messages: string[];
  outcome: AdjustOutcome;
  /** Offline or timeout: tell the connection. */
  connection: boolean;
}

/** Maps by `.code` first, then `.kind`, never by HTTP status (`P0002` and `55000` are HTTP 500). */
export function mapAdjustError(e: unknown): AdjustError {
  const out = (outcome: AdjustOutcome, ...messages: string[]): AdjustError => ({
    messages,
    outcome,
    connection: outcome === "unknown",
  });
  if (!(e instanceof AdminApiError)) return out("keep", GENERIC);
  if (e.code === "P0002") return out("close", "Batch not found");
  if (e.code === "55000")
    return out("close", "This batch cannot be adjusted yet");
  if (e.code === "23514")
    return out(
      "fields",
      "The batch changed and this change no longer fits. Check the numbers and try again",
    );
  if (e.code === "42501" || e.kind === "forbidden")
    return out("keep", "You are not allowed to do this");
  if (e.code === "22023")
    return out(
      "keep",
      "The adjustment was rejected. Check the change, category and reason and try again",
    );
  if (e.kind === "offline" || e.kind === "timeout")
    return out(
      "unknown",
      "No answer from the server. Try again.",
      "If you are not sure it went through, press Cancel and check the history under the batch.",
    );
  if (e.kind === "unauthorized")
    return out("keep", "Your session ended. Sign out and sign in again.");
  return out("keep", GENERIC);
}
