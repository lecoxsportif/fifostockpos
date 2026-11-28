import { MIN_PASSWORD_LENGTH } from "./constants";
import { MSG } from "./messages";

export interface PasswordFormErrors {
  current: string | null;
  next: string | null;
  repeat: string | null;
}

/** The checks of the Change password screen, in the order the messages are listed (#71). */
export function validatePasswordChange(
  current: string,
  next: string,
  repeat: string,
): PasswordFormErrors {
  return {
    current: current === "" ? MSG.enterCurrentPassword : null,
    next:
      next === ""
        ? MSG.enterNewPassword
        : next.length < MIN_PASSWORD_LENGTH
          ? MSG.shortPassword
          : current !== "" && next === current
            ? MSG.samePassword
            : null,
    repeat: repeat !== next ? MSG.passwordMismatch : null,
  };
}

export const hasErrors = (e: PasswordFormErrors) =>
  e.current !== null || e.next !== null || e.repeat !== null;
