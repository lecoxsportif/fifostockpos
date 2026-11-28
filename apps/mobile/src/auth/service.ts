import { RoleSchema } from "@fifostockpos/shared";
import type { AuthSession } from "../db";
import { DifferentUserError, PendingUploadsError } from "../db";
import { snapshotBlockers } from "./blockers";
import {
  EXPIRY_MARGIN_SECONDS,
  PROFILE_KEY,
  PROFILE_REFRESH_MIN_INTERVAL_MS,
  SESSION_KEY,
  SIGN_OUT_TIMEOUT_MS,
} from "./constants";
import { MSG } from "./messages";
import {
  AuthError,
  type Access,
  type AuthClient,
  type AuthState,
  type AuthTokens,
  type CachedProfile,
  type DataLayerPort,
  type KeyValueStore,
  type ProfileRow,
  type Role,
} from "./types";

export interface AuthServiceOptions {
  client: AuthClient;
  store: KeyValueStore;
  /** Called at most once per service, lazily, and only for Cashier and Buyer. */
  createDataLayer: (session: AuthSession) => DataLayerPort;
  /**
   * Admin sign-out only: removes this phone's push token on the server (#61). Called before the
   * session is dropped, waited for at most SIGN_OUT_TIMEOUT_MS, and its failure never blocks the
   * sign-out.
   */
  onAdminSignOut?: () => Promise<void>;
  /** Epoch ms. */
  now?: () => number;
}

export type SignInResult = { ok: true } | { ok: false; message: string };

export type ChangePasswordResult =
  | { ok: true }
  | {
      ok: false;
      /** The typed current password was refused: the screen clears its fields. */
      wrongCurrent: boolean;
      message: string;
    };

export type SignOutResult =
  | { kind: "done" }
  | { kind: "blocked"; message: string }
  | { kind: "pending"; pending: number; canDiscard: boolean }
  | { kind: "failed"; message: string };

export type ProfileRefreshResult =
  "updated" | "unchanged" | "offline" | "failed" | "ended";

export interface AuthService {
  getState(): AuthState;
  subscribe(listener: () => void): () => void;
  /** Reads secure storage. No network. Safe to call more than once. */
  start(): Promise<void>;
  /** Background work after the first screen: connect, token and profile refresh. */
  startBackground(): Promise<void>;
  signIn(email: string, password: string): Promise<SignInResult>;
  signOut(opts?: { discardPending?: boolean }): Promise<SignOutResult>;
  /**
   * The signed-in user changes their own password (#71). Needs a connection; changes nothing
   * locally unless the server accepted it, then keeps this phone signed in with the fresh tokens.
   * Local data and the upload queue are never touched.
   */
  changePassword(current: string, next: string): Promise<ChangePasswordResult>;
  refreshProfile(): Promise<ProfileRefreshResult>;
  /** The app came back to the foreground (throttled). */
  onForeground(): Promise<void>;
  /**
   * The one data layer instance `connect` uses; null for Admin, No access and
   * signed-out users, who never get one.
   */
  getDataLayer(): DataLayerPort | null;
  /** The one long-lived session #23's data layer reads. */
  readonly session: AuthSession;
}

const SIGNED_OUT: AuthState = { status: "signedOut", notice: null };

function accessOf(role: Role | null, active: boolean): Access {
  return role !== null && active ? role : "none";
}

const usesDataLayer = (access: Access) =>
  access === "cashier" || access === "buyer";

function parseSession(raw: string): AuthTokens | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      v &&
      typeof v.accessToken === "string" &&
      v.accessToken &&
      typeof v.refreshToken === "string" &&
      v.refreshToken &&
      typeof v.userId === "string" &&
      v.userId &&
      typeof v.email === "string" &&
      typeof v.expiresAt === "number" &&
      Number.isFinite(v.expiresAt)
    ) {
      return {
        accessToken: v.accessToken,
        refreshToken: v.refreshToken,
        userId: v.userId,
        email: v.email,
        expiresAt: v.expiresAt,
      };
    }
  } catch {
    // falls through
  }
  return null;
}

function parseProfile(raw: string): CachedProfile | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      v &&
      typeof v.userId === "string" &&
      typeof v.active === "boolean" &&
      typeof v.cachedAt === "number" &&
      (v.role === null || RoleSchema.safeParse(v.role).success)
    ) {
      return {
        userId: v.userId,
        role: v.role as Role | null,
        active: v.active,
        cachedAt: v.cachedAt,
      };
    }
  } catch {
    // falls through
  }
  return null;
}

function toCached(
  userId: string,
  row: ProfileRow | null,
  cachedAt: number,
): CachedProfile {
  if (!row) return { userId, role: null, active: false, cachedAt };
  const role = RoleSchema.safeParse(row.role);
  return {
    userId,
    role: role.success ? role.data : null,
    active: row.active,
    cachedAt,
  };
}

function signInMessage(e: unknown): string {
  if (e instanceof AuthError) {
    switch (e.kind) {
      case "invalid_credentials":
        return MSG.wrongCredentials;
      case "offline":
        return MSG.offlineSignIn;
      case "timeout":
        return MSG.timeout;
      case "rate_limited":
        return MSG.rateLimited;
      case "banned":
        return MSG.banned;
      case "invalid_request":
        return MSG.invalidRequest;
      default:
        return MSG.generic;
    }
  }
  return MSG.generic;
}

function changePasswordFailure(e: unknown): ChangePasswordResult {
  const failed = (message: string): ChangePasswordResult => ({
    ok: false,
    wrongCurrent: false,
    message,
  });
  if (!(e instanceof AuthError)) return failed(MSG.changePasswordFailed);
  switch (e.kind) {
    case "wrong_password":
      return {
        ok: false,
        wrongCurrent: true,
        message: MSG.wrongCurrentPassword,
      };
    case "weak_password":
      return failed(MSG.shortPassword);
    case "same_password":
      return failed(MSG.samePassword);
    case "offline":
      return failed(MSG.offlineChangePassword);
    case "rate_limited":
      return failed(MSG.rateLimited);
    default:
      return failed(MSG.changePasswordFailed);
  }
}

export function createAuthService(opts: AuthServiceOptions): AuthService {
  const { client, store } = opts;
  const now = opts.now ?? Date.now;

  let state: AuthState = { status: "loading" };
  let tokens: AuthTokens | null = null;
  let profile: CachedProfile | null = null;
  let dataLayer: DataLayerPort | null = null;
  let startPromise: Promise<void> | null = null;
  let refreshInflight: Promise<void> | null = null;
  let profileInflight: Promise<ProfileRefreshResult> | null = null;
  let signInInflight: Promise<SignInResult> | null = null;
  let signOutInflight: Promise<SignOutResult> | null = null;
  let changePasswordInflight: Promise<ChangePasswordResult> | null = null;
  let lastForegroundRefresh = Number.NEGATIVE_INFINITY;
  const listeners = new Set<() => void>();

  function setState(next: AuthState) {
    state = next;
    listeners.forEach((l) => l());
  }

  function signedInState(t: AuthTokens, p: CachedProfile): AuthState {
    return {
      status: "signedIn",
      userId: t.userId,
      email: t.email,
      role: p.role,
      active: p.active,
      access: accessOf(p.role, p.active),
    };
  }

  const ensureDataLayer = (): DataLayerPort => {
    dataLayer ??= opts.createDataLayer(session);
    return dataLayer;
  };

  async function wipeStorage(): Promise<void> {
    await Promise.allSettled([
      store.deleteItem(SESSION_KEY),
      store.deleteItem(PROFILE_KEY),
    ]);
  }

  /** The session is over without a sign-out: local data is left alone. */
  async function endSession(notice: string | null): Promise<void> {
    await wipeStorage();
    tokens = null;
    profile = null;
    setState({ status: "signedOut", notice });
  }

  function serverSignOut(accessToken: string): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SIGN_OUT_TIMEOUT_MS);
    });
    Promise.race([client.signOut(accessToken), timeout])
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  }

  /** Best effort and bounded: nothing here may keep a user from signing out. */
  async function runAdminSignOutHook(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SIGN_OUT_TIMEOUT_MS);
    });
    try {
      await Promise.race([
        Promise.resolve().then(() => opts.onAdminSignOut?.()),
        timeout,
      ]);
    } catch {
      // ignored on purpose
    } finally {
      clearTimeout(timer);
    }
  }

  function connectInBackground(): void {
    Promise.resolve()
      .then(() => ensureDataLayer().connect())
      .catch((e: unknown) => {
        // Never log tokens or the profile; the error name is enough.
        console.warn(
          `Data layer connect failed (${e instanceof Error ? e.name : "error"})`,
        );
      });
  }

  // ---- startup -------------------------------------------------------------

  async function load(): Promise<void> {
    let rawSession: string | null;
    let rawProfile: string | null;
    try {
      [rawSession, rawProfile] = await Promise.all([
        store.getItem(SESSION_KEY),
        store.getItem(PROFILE_KEY),
      ]);
    } catch {
      await wipeStorage();
      setState(SIGNED_OUT);
      return;
    }
    if (rawSession === null && rawProfile === null) {
      setState(SIGNED_OUT);
      return;
    }
    const t = rawSession === null ? null : parseSession(rawSession);
    const p = rawProfile === null ? null : parseProfile(rawProfile);
    if (!t || !p || t.userId !== p.userId) {
      await wipeStorage();
      setState(SIGNED_OUT);
      return;
    }
    tokens = t;
    profile = p;
    setState(signedInState(t, p));
  }

  // ---- tokens --------------------------------------------------------------

  function refreshTokens(): Promise<void> {
    if (refreshInflight) return refreshInflight;
    const old = tokens;
    if (!old) return Promise.reject(new Error("Signed out"));
    const run = (async () => {
      try {
        const fresh = await client.refreshSession(old.refreshToken);
        const next: AuthTokens = { ...fresh, email: fresh.email || old.email };
        // The refresh token rotated: persist before anything uses the new tokens.
        await store.setItem(SESSION_KEY, JSON.stringify(next));
        if (tokens === old) tokens = next;
      } catch (e) {
        if (
          e instanceof AuthError &&
          e.kind === "session_ended" &&
          tokens === old
        ) {
          await endSession(MSG.sessionEnded);
        }
        throw e;
      }
    })();
    refreshInflight = run;
    const clear = () => {
      if (refreshInflight === run) refreshInflight = null;
    };
    run.then(clear, clear);
    return run;
  }

  async function getAccessToken(): Promise<string> {
    if (!tokens) throw new Error("Signed out");
    if (tokens.expiresAt - now() / 1000 <= EXPIRY_MARGIN_SECONDS)
      await refreshTokens();
    if (!tokens) throw new Error("Signed out");
    return tokens.accessToken;
  }

  const session: AuthSession = {
    get userId() {
      if (!tokens) throw new Error("Signed out");
      return tokens.userId;
    },
    getAccessToken,
    async refresh() {
      await refreshTokens();
    },
  };

  // ---- profile -------------------------------------------------------------

  async function doRefreshProfile(): Promise<ProfileRefreshResult> {
    const who = tokens;
    const before = profile;
    if (!who || !before) return "failed";
    let row: ProfileRow | null;
    try {
      try {
        row = await client.fetchProfile(await getAccessToken(), who.userId);
      } catch (e) {
        if (!(e instanceof AuthError && e.kind === "unauthorized")) throw e;
        await refreshTokens();
        row = await client.fetchProfile(await getAccessToken(), who.userId);
      }
    } catch (e) {
      if (e instanceof AuthError) {
        if (e.kind === "session_ended") return "ended";
        if (e.kind === "unauthorized") {
          if (tokens?.userId === who.userId) await endSession(MSG.sessionEnded);
          return "ended";
        }
        if (e.kind === "offline" || e.kind === "timeout") return "offline";
      }
      return "failed";
    }
    if (tokens === null || tokens.userId !== who.userId) return "failed";
    const next = toCached(who.userId, row, now());
    try {
      await store.setItem(PROFILE_KEY, JSON.stringify(next));
    } catch {
      return "failed";
    }
    profile = next;
    const changed = next.role !== before.role || next.active !== before.active;
    if (!changed) return "unchanged";
    const wasData = usesDataLayer(accessOf(before.role, before.active));
    setState(signedInState(tokens, next));
    if (!wasData && usesDataLayer(accessOf(next.role, next.active)))
      connectInBackground();
    return "updated";
  }

  function refreshProfile(): Promise<ProfileRefreshResult> {
    if (profileInflight) return profileInflight;
    const run = doRefreshProfile();
    profileInflight = run;
    const clear = () => {
      if (profileInflight === run) profileInflight = null;
    };
    run.then(clear, clear);
    return run;
  }

  // ---- public operations ---------------------------------------------------

  async function doSignIn(
    email: string,
    password: string,
  ): Promise<SignInResult> {
    if (state.status === "signedOut" && state.notice !== null)
      setState(SIGNED_OUT);
    let t: AuthTokens;
    let row: ProfileRow | null;
    try {
      t = await client.signInWithPassword(email, password);
      row = await client.fetchProfile(t.accessToken, t.userId);
    } catch (e) {
      return { ok: false, message: signInMessage(e) };
    }
    const cached = toCached(t.userId, row, now());
    tokens = t;
    if (usesDataLayer(accessOf(cached.role, cached.active))) {
      try {
        await ensureDataLayer().connect();
      } catch (e) {
        tokens = null;
        serverSignOut(t.accessToken);
        return {
          ok: false,
          message:
            e instanceof DifferentUserError ? MSG.differentUser : MSG.generic,
        };
      }
    }
    try {
      await store.setItem(SESSION_KEY, JSON.stringify(t));
      await store.setItem(PROFILE_KEY, JSON.stringify(cached));
    } catch {
      tokens = null;
      await wipeStorage();
      return { ok: false, message: MSG.generic };
    }
    profile = cached;
    setState(signedInState(t, cached));
    return { ok: true };
  }

  async function doSignOut(opts2?: {
    discardPending?: boolean;
  }): Promise<SignOutResult> {
    const current = tokens;
    const p = profile;
    if (!current || !p) return { kind: "done" };

    for (const blocker of snapshotBlockers()) {
      let message: string | null;
      try {
        message = await blocker();
      } catch {
        return { kind: "blocked", message: MSG.signOutCheckFailed };
      }
      if (message !== null && message !== undefined)
        return { kind: "blocked", message };
    }

    const hasLocalData = p.role === "cashier" || p.role === "buyer";
    if (hasLocalData) {
      // Only a Buyer may discard unsent records; a Cashier's sales are the ledger.
      const discard = opts2?.discardPending === true && p.role === "buyer";
      try {
        const layer = ensureDataLayer();
        if (discard) await layer.clearLocalData({ discardPending: true });
        else await layer.clearLocalData();
      } catch (e) {
        if (e instanceof PendingUploadsError)
          return {
            kind: "pending",
            pending: e.pending,
            canDiscard: p.role === "buyer",
          };
        return { kind: "failed", message: MSG.signOutFailed };
      }
    }

    if (p.role === "admin" && opts.onAdminSignOut) await runAdminSignOutHook();

    const results = await Promise.allSettled([
      store.deleteItem(SESSION_KEY),
      store.deleteItem(PROFILE_KEY),
    ]);
    if (results.some((r) => r.status === "rejected"))
      return { kind: "failed", message: MSG.signOutFailed };
    tokens = null;
    profile = null;
    lastForegroundRefresh = Number.NEGATIVE_INFINITY;
    setState(SIGNED_OUT);
    serverSignOut(current.accessToken);
    return { kind: "done" };
  }

  async function doChangePassword(
    current: string,
    next: string,
  ): Promise<ChangePasswordResult> {
    const who = tokens;
    if (!who) return changePasswordFailure(new Error("Signed out"));
    // A refresh in flight would store tokens of the session this change ends.
    if (refreshInflight) await refreshInflight.catch(() => undefined);
    let answer: Awaited<ReturnType<AuthClient["changePassword"]>>;
    try {
      try {
        answer = await client.changePassword(
          await getAccessToken(),
          current,
          next,
        );
      } catch (e) {
        if (!(e instanceof AuthError && e.kind === "unauthorized")) throw e;
        await refreshTokens();
        answer = await client.changePassword(
          await getAccessToken(),
          current,
          next,
        );
      }
    } catch (e) {
      if (e instanceof AuthError && e.kind === "unauthorized") {
        if (tokens?.userId === who.userId) await endSession(MSG.sessionEnded);
        return changePasswordFailure(e);
      }
      return changePasswordFailure(e);
    }
    // The password has changed. The server ended every other session, so this phone must hold
    // the fresh tokens (without them the ones it has stay valid).
    if (answer.session && tokens?.userId === who.userId) {
      const fresh: AuthTokens = {
        ...answer.session,
        userId: who.userId,
        email: who.email,
      };
      tokens = fresh;
      try {
        await store.setItem(SESSION_KEY, JSON.stringify(fresh));
      } catch {
        // The stored tokens are now ended ones: sign in again instead of failing later.
        await endSession(MSG.passwordChangedSignIn);
      }
    }
    return { ok: true };
  }

  const once = <T>(
    get: () => Promise<T> | null,
    set: (p: Promise<T> | null) => void,
    make: () => Promise<T>,
  ): Promise<T> => {
    const existing = get();
    if (existing) return existing;
    const run = make();
    set(run);
    const clear = () => set(null);
    run.then(clear, clear);
    return run;
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      startPromise ??= load();
      return startPromise;
    },
    async startBackground() {
      if (state.status !== "signedIn") return;
      if (usesDataLayer(state.access)) connectInBackground();
      await refreshProfile();
    },
    signIn: (email, password) =>
      once(
        () => signInInflight,
        (p) => (signInInflight = p),
        () => doSignIn(email, password),
      ),
    signOut: (o) =>
      once(
        () => signOutInflight,
        (p) => (signOutInflight = p),
        () => doSignOut(o),
      ),
    changePassword: (current, next) => {
      if (changePasswordInflight) return changePasswordInflight;
      const run = doChangePassword(current, next);
      changePasswordInflight = run;
      const clear = () => {
        if (changePasswordInflight === run) changePasswordInflight = null;
      };
      run.then(clear, clear);
      return run;
    },
    refreshProfile,
    async onForeground() {
      if (state.status !== "signedIn") return;
      const t = now();
      if (t - lastForegroundRefresh < PROFILE_REFRESH_MIN_INTERVAL_MS) return;
      lastForegroundRefresh = t;
      await refreshProfile();
    },
    getDataLayer() {
      if (state.status !== "signedIn" || !usesDataLayer(state.access))
        return null;
      return ensureDataLayer();
    },
    session,
  };
}
