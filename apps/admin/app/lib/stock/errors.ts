import { MSG_NO_ANSWER, MSG_WRONG } from "../constants";
import type { Fail } from "../data/types";

export type AdjustOutcome =
  /** The form keeps its text. */
  | "keep"
  /** The form closes and the lists reload. */
  | "close"
  /** The form goes back to the fields and the lists reload. */
  | "fields"
  /** No answer: the call may have worked. */
  | "unknown"
  /** The session ended: the page shows its own notice and keeps everything. */
  | "session";

export interface AdjustError {
  messages: string[];
  outcome: AdjustOutcome;
}

/** Maps by `code` first, then `kind`, never by HTTP status (`P0002` and `55000` are HTTP 500). */
export function mapAdjustError(f: Fail): AdjustError {
  const out = (outcome: AdjustOutcome, ...messages: string[]): AdjustError => ({
    messages,
    outcome,
  });
  if (f.code === "P0002") return out("close", "Batch not found");
  if (f.code === "55000")
    return out("close", "This batch cannot be adjusted yet");
  if (f.code === "23514")
    return out(
      "fields",
      "The batch changed and this change no longer fits. Check the numbers and try again",
    );
  if (f.code === "42501" || f.kind === "forbidden")
    return out("keep", "You are not allowed to do this");
  if (f.code === "22023")
    return out(
      "keep",
      "The adjustment was rejected. Check the change, category and reason and try again",
    );
  if (f.kind === "no_answer")
    return out(
      "unknown",
      MSG_NO_ANSWER,
      "If you are not sure it went through, press Cancel and check the history under the batch.",
    );
  if (f.kind === "unauthorized") return out("session");
  return out("keep", MSG_WRONG);
}
