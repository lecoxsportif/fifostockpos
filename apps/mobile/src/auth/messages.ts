export const MSG = {
  offlineSignIn: "You need an internet connection to sign in",
  timeout: "The server did not answer. Check your connection and try again",
  rateLimited: "Too many attempts. Wait a minute and try again",
  banned: "This account cannot sign in. Contact the owner",
  invalidRequest: "Check your email and password and try again",
  wrongCredentials: "Wrong email or password",
  generic: "Something went wrong. Try again",
  differentUser:
    "This phone still holds unsent records of another user. That user must sign in here first, or contact the owner.",
  sessionEnded: "Your session ended. Sign in again.",
  enterEmail: "Enter your email",
  invalidEmail: "Enter a valid email address",
  enterPassword: "Enter your password",
  signOutCheckFailed: "Could not check whether you can sign out. Try again.",
  signOutFailed: "Could not sign out. Try again.",
  checkOffline: "You need an internet connection to check",
  checkFailed: "Could not check. Try again",
} as const;
