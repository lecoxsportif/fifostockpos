import type { SignOutBlocker } from "./types";

const blockers: SignOutBlocker[] = [];

/** Adds a check that can stop sign-out. Returns the function that removes it. */
export function registerSignOutBlocker(blocker: SignOutBlocker): () => void {
  const entry: SignOutBlocker = () => blocker();
  blockers.push(entry);
  return () => {
    const i = blockers.indexOf(entry);
    if (i >= 0) blockers.splice(i, 1);
  };
}

/** Registration order; the first non-null message wins. */
export function snapshotBlockers(): SignOutBlocker[] {
  return [...blockers];
}
