import type { Role } from "@fifostockpos/shared";
import type { DataLayer } from "../db";

export type { Role };

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch seconds. */
  expiresAt: number;
  userId: string;
  email: string;
}

/** A row of `profiles`. `role` is any string the server holds, or null. */
export interface ProfileRow {
  role: string | null;
  active: boolean;
}

export interface AuthClient {
  signInWithPassword(email: string, password: string): Promise<AuthTokens>;
  refreshSession(refreshToken: string): Promise<AuthTokens>;
  /** null means there is no profile row. */
  fetchProfile(accessToken: string, userId: string): Promise<ProfileRow | null>;
  signOut(accessToken: string): Promise<void>;
  /**
   * The signed-in user changes their own password (Edge Function `change-password`, #71). The
   * server checks the current password and ends every other session of the user. `session` is a
   * fresh set of tokens for this phone, or null when the server could not make one (the tokens
   * this phone holds are then still valid).
   */
  changePassword(
    accessToken: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<{ session: Omit<AuthTokens, "userId" | "email"> | null }>;
}

export type AuthErrorKind =
  | "invalid_credentials"
  | "offline"
  | "timeout"
  | "rate_limited"
  | "banned"
  | "invalid_request"
  | "session_ended"
  | "unauthorized"
  | "wrong_password"
  | "weak_password"
  | "same_password"
  | "server";

export class AuthError extends Error {
  readonly kind: AuthErrorKind;
  constructor(kind: AuthErrorKind, message?: string) {
    super(message ?? `Auth request failed: ${kind}`);
    this.name = "AuthError";
    this.kind = kind;
  }
}

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

/** A message means "blocked", null means "allowed". */
export type SignOutBlocker = () => string | null | Promise<string | null>;

/** What screens may use. Deliberately has no `items.priceState`. */
export type DataLayerPort = Pick<
  DataLayer,
  | "connect"
  | "clearLocalData"
  | "watchPendingCount"
  | "watchOldestQueuedAt"
  | "failedUploads"
  | "newId"
  | "now"
  | "status"
  | "watchStatus"
  | "syncNow"
> & {
  items: Pick<DataLayer["items"], "findByBarcode" | "search" | "get">;
  sellable: Pick<DataLayer["sellable"], "watch" | "findByBarcode">;
  submissions: Pick<
    DataLayer["submissions"],
    "record" | "recordMakola" | "watchMine" | "retryFailedPhoto"
  >;
  photoUploads: Pick<DataLayer["photoUploads"], "watch">;
  shifts: Pick<
    DataLayer["shifts"],
    "open" | "close" | "current" | "watchCurrent"
  >;
  sales: Pick<
    DataLayer["sales"],
    | "record"
    | "get"
    | "watchForShift"
    | "watchDetail"
    | "watchRejectedForShift"
    | "watchRejection"
  >;
  refunds: Pick<DataLayer["refunds"], "record" | "recordMany">;
};

/** What is kept in secure storage under `fifostockpos.profile`. */
export interface CachedProfile {
  userId: string;
  role: Role | null;
  active: boolean;
  /** Epoch ms. */
  cachedAt: number;
}

/** Which home a user has. "none" is the No access case. */
export type Access = Role | "none";

export type AuthState =
  | { status: "loading" }
  | { status: "signedOut"; notice: string | null }
  | {
      status: "signedIn";
      userId: string;
      email: string;
      role: Role | null;
      active: boolean;
      access: Access;
    };
