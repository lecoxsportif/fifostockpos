import type { AuthState } from "../auth/types";
import { ALERTS_ROUTE, SYNC_ROUTE } from "./constants";

/**
 * A push carries `data.route`, but only the low-stock list is ever opened: anything else in the
 * payload is ignored, so a push can never send the app to another screen.
 */
export const isLowStockTap = (data: Record<string, unknown>): boolean =>
  data.route === ALERTS_ROUTE;

let pending = false;

/**
 * The user tapped a low-stock push. A signed-in Admin goes to the list at once. Anyone else who is
 * signed in is left where they are (a push is only meant for an Admin). Signed out, or while the
 * session is still loading, the wish is remembered: `takePendingTarget` hands it to the redirect
 * that follows the sign-in (or the start-up).
 */
export function handleTap(
  data: Record<string, unknown>,
  state: AuthState,
  push: (href: string) => void,
): void {
  if (!isLowStockTap(data)) return;
  if (state.status === "signedIn") {
    if (state.access === "admin") push(ALERTS_ROUTE);
    return;
  }
  pending = true;
}

/**
 * Where a redirect to the user's home should go instead, or null: the low-stock list for a
 * signed-in Admin with a remembered tap. Pure, so a render may call it any number of times; the
 * redirect calls `clearPendingTap` once it has used the answer.
 */
export function peekPendingTarget(state: AuthState): string | null {
  if (!pending || state.status !== "signedIn") return null;
  return state.access === "admin" ? ALERTS_ROUTE : null;
}

/** Forgets the remembered tap: it was used, or the signed-in user is not an Admin. */
export function clearPendingTap(): void {
  pending = false;
}

export function resetPendingTapForTests(): void {
  pending = false;
}

/**
 * The user tapped the stale-upload notification (#163). Only `/sync-status` is honoured, and only
 * for a signed-in Cashier or Buyer. Anyone else (Admin, no access, signed out, loading) gets
 * nothing, and nothing is remembered for the next sign-in.
 */
export function handleStaleTap(
  data: Record<string, unknown>,
  state: AuthState,
  push: (href: string) => void,
): void {
  if (data.route !== SYNC_ROUTE) return;
  if (
    state.status === "signedIn" &&
    (state.access === "cashier" || state.access === "buyer")
  )
    push(SYNC_ROUTE);
}
