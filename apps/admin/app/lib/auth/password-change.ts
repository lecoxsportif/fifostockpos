import { MIN_PASSWORD_LENGTH } from "../constants";

/** The words of the Change password form; the same as the mobile screen (#71). */
export const PASSWORD_MSG = {
  enterCurrent: "Enter your current password",
  enterNew: "Enter a new password",
  tooShort: "Use at least 8 characters",
  mismatch: "The two passwords do not match",
  same: "Choose a different password",
  wrongCurrent: "Current password is wrong",
  changed: "Password changed",
  failed: "Could not change the password. Try again.",
} as const;

export interface ChangePasswordState {
  currentError?: string;
  newError?: string;
  repeatError?: string;
  formError?: string;
  /** The password was changed. Never holds a password or a token. */
  done?: boolean;
}

/** The rules of the form; a state without errors means the request may be sent. */
export function checkPasswords(
  current: string,
  next: string,
  repeat: string,
): ChangePasswordState {
  const state: ChangePasswordState = {};
  if (current === "") state.currentError = PASSWORD_MSG.enterCurrent;
  if (next === "") state.newError = PASSWORD_MSG.enterNew;
  else if (next.length < MIN_PASSWORD_LENGTH)
    state.newError = PASSWORD_MSG.tooShort;
  else if (current !== "" && next === current)
    state.newError = PASSWORD_MSG.same;
  if (repeat !== next) state.repeatError = PASSWORD_MSG.mismatch;
  return state;
}
