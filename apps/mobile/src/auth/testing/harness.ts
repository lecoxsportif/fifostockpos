import { DISCONNECTED_STATUS, type SyncStatusInfo } from "../../db/types";
import { createAuthService, type AuthService } from "../service";
import { PROFILE_KEY, SESSION_KEY } from "../constants";
import {
  AuthError,
  type AuthClient,
  type AuthTokens,
  type CachedProfile,
  type DataLayerPort,
  type KeyValueStore,
  type ProfileRow,
} from "../types";

export const T0 = Date.UTC(2026, 10, 14, 12, 0, 0);

export interface Account {
  email: string;
  password: string;
  id: string;
  profile: ProfileRow | null;
}

/** The seed accounts (README "Seed data"); passwords are the public dev ones. */
export const ACCOUNTS = {
  cashier: acct("cashier@fifostockpos.test", "Dev-Cashier-Pass-01", "c1", {
    role: "cashier",
    active: true,
  }),
  cashier2: acct("cashier2@fifostockpos.test", "Dev-Cashier2-Pass-01", "c2", {
    role: "cashier",
    active: true,
  }),
  buyer: acct("buyer@fifostockpos.test", "Dev-Buyer-Pass-01", "b1", {
    role: "buyer",
    active: true,
  }),
  buyer2: acct("buyer2@fifostockpos.test", "Dev-Buyer2-Pass-01", "b2", {
    role: "buyer",
    active: true,
  }),
  admin: acct("admin@fifostockpos.test", "Dev-Admin-Pass-01", "a1", {
    role: "admin",
    active: true,
  }),
  inactive: acct("inactive@fifostockpos.test", "Dev-Inactive-Pass-01", "i1", {
    role: "cashier",
    active: false,
  }),
} satisfies Record<string, Account>;

function acct(
  email: string,
  password: string,
  n: string,
  profile: ProfileRow | null,
): Account {
  return {
    email,
    password,
    id: `00000000-0000-4000-8000-0000000000${n.padEnd(2, "0")}`,
    profile,
  };
}

export class FakeStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  readonly writes: string[] = [];
  getFails = false;
  deleteFails: string | boolean = false;
  /** Resolves getItem only when called; used to hold the Loading gate. */
  gate: Promise<void> | null = null;

  async getItem(key: string) {
    if (this.gate) await this.gate;
    if (this.getFails) throw new Error("keystore unavailable");
    return this.data.get(key) ?? null;
  }
  async setItem(key: string, value: string) {
    this.writes.push(key);
    this.data.set(key, value);
  }
  async deleteItem(key: string) {
    if (this.deleteFails === true || this.deleteFails === key)
      throw new Error("keystore unavailable");
    this.data.delete(key);
  }
  keys() {
    return [...this.data.keys()].sort();
  }
}

export const tokensFor = (
  a: Account,
  over: Partial<AuthTokens> = {},
): AuthTokens => ({
  accessToken: `access-${a.id}-1`,
  refreshToken: `refresh-${a.id}-1`,
  expiresAt: Math.floor(T0 / 1000) + 3600,
  userId: a.id,
  email: a.email,
  ...over,
});

export function seedStore(
  store: FakeStore,
  a: Account,
  opts: {
    tokens?: Partial<AuthTokens>;
    profile?: Partial<CachedProfile>;
  } = {},
) {
  store.data.set(SESSION_KEY, JSON.stringify(tokensFor(a, opts.tokens)));
  store.data.set(
    PROFILE_KEY,
    JSON.stringify({
      userId: a.id,
      role: a.profile?.role ?? null,
      active: a.profile?.active ?? false,
      cachedAt: T0,
      ...opts.profile,
    }),
  );
}

export class FakeClient implements AuthClient {
  readonly log: string[] = [];
  accounts: Account[] = Object.values(ACCOUNTS).map((a) => ({ ...a }));
  /** Per user id: the first token generation that is still valid (a password change ends older ones). */
  private minGeneration = new Map<string, number>();
  /** Set to answer the next changePassword calls with this error instead of the fake server. */
  changePasswordFails: AuthError | null = null;
  /** What the fake server returns as `session` on success (null: it could not make one). */
  changePasswordNoSession = false;
  /** Set to make every call reject with this kind. */
  failAll: AuthError | null = null;
  profileOverride: ProfileRow | null | undefined = undefined;
  hold: Promise<void> | null = null;
  private n = 1;

  signInWithPassword = jest.fn(async (email: string, password: string) => {
    this.log.push("signIn");
    if (this.hold) await this.hold;
    if (this.failAll) throw this.failAll;
    const a = this.accounts.find((x) => x.email === email);
    if (!a || a.password !== password)
      throw new AuthError("invalid_credentials");
    return tokensFor(a);
  });

  refreshSession = jest.fn(async (refreshToken: string) => {
    this.log.push("refresh");
    if (this.failAll) throw this.failAll;
    const a = this.accounts.find((x) => refreshToken.includes(x.id));
    if (!a) throw new AuthError("session_ended");
    const generation = Number(/-(\d+)$/.exec(refreshToken)?.[1] ?? 0);
    if (generation < (this.minGeneration.get(a.id) ?? 0))
      throw new AuthError("session_ended");
    this.n += 1;
    return tokensFor(a, {
      accessToken: `access-${a.id}-${this.n}`,
      refreshToken: `refresh-${a.id}-${this.n}`,
    });
  });

  fetchProfile = jest.fn(async (_token: string, userId: string) => {
    this.log.push("profile");
    if (this.failAll) throw this.failAll;
    if (this.profileOverride !== undefined) return this.profileOverride;
    return this.accounts.find((x) => x.id === userId)?.profile ?? null;
  });

  /** The server side of #71: the token names the user; the password is checked and replaced. */
  changePassword = jest.fn(
    async (accessToken: string, current: string, next: string) => {
      this.log.push("changePassword");
      if (this.failAll) throw this.failAll;
      if (this.changePasswordFails) throw this.changePasswordFails;
      if (this.hold) await this.hold;
      const a = this.accounts.find((x) => accessToken.includes(x.id));
      const generation = Number(/-(\d+)$/.exec(accessToken)?.[1] ?? 0);
      if (!a || generation < (this.minGeneration.get(a.id) ?? 0))
        throw new AuthError("unauthorized");
      if (a.password !== current) throw new AuthError("wrong_password");
      if (next.length < 8) throw new AuthError("weak_password");
      if (next === current) throw new AuthError("same_password");
      a.password = next;
      this.n += 1;
      this.minGeneration.set(a.id, this.n);
      if (this.changePasswordNoSession) return { session: null };
      const t = tokensFor(a, {
        accessToken: `access-${a.id}-${this.n}`,
        refreshToken: `refresh-${a.id}-${this.n}`,
      });
      return {
        session: {
          accessToken: t.accessToken,
          refreshToken: t.refreshToken,
          expiresAt: t.expiresAt,
        },
      };
    },
  );

  signOut = jest.fn(async () => {
    this.log.push("signOut");
    if (this.failAll) throw this.failAll;
  });

  get calls() {
    return this.log.length;
  }
}

export interface Env {
  clock: { ms: number };
  store: FakeStore;
  client: FakeClient;
  layer: {
    connect: jest.Mock;
    clearLocalData: jest.Mock;
    status: jest.Mock;
    watchStatus: jest.Mock;
    syncNow: jest.Mock;
    watchPendingCount: jest.Mock;
    watchOldestQueuedAt: jest.Mock;
    failedUploads: { watch: jest.Mock };
    submissions: { watchMine: jest.Mock; retryFailedPhoto: jest.Mock };
    photoUploads: { watch: jest.Mock };
    shifts: { watchCurrent: jest.Mock; current: jest.Mock };
  };
  layerCreated: jest.Mock;
  service: AuthService;
}

export function makeEnv(
  opts: {
    store?: FakeStore;
    client?: FakeClient;
    /** A real data layer (for example over FakeDatabase) instead of the mock. */
    dataLayer?: DataLayerPort;
    /** The Admin sign-out hook (#61). */
    onAdminSignOut?: () => Promise<void>;
  } = {},
): Env {
  const clock = { ms: T0 };
  const store = opts.store ?? new FakeStore();
  const client = opts.client ?? new FakeClient();
  const layer = {
    connect: jest.fn(async () => {}),
    clearLocalData: jest.fn<Promise<void>, [{ discardPending?: boolean }?]>(
      async () => {},
    ),
    status: jest.fn(() => ({ ...DISCONNECTED_STATUS, connected: true })),
    watchStatus: jest.fn((cb: (s: SyncStatusInfo) => void) => {
      cb({ ...DISCONNECTED_STATUS, connected: true });
      return jest.fn();
    }),
    syncNow: jest.fn(async () => ({ kind: "offline" as const })),
    // Default: call back at once with 0 and hand back an unsubscribe function.
    watchPendingCount: jest.fn((cb: (n: number) => void) => {
      cb(0);
      return jest.fn();
    }),
    watchOldestQueuedAt: jest.fn((cb: (at: string | null) => void) => {
      cb(null);
      return jest.fn();
    }),
    failedUploads: {
      watch: jest.fn((cb: (rows: unknown[]) => void) => {
        cb([]);
        return jest.fn();
      }),
    },
    submissions: {
      watchMine: jest.fn((cb: (rows: unknown[]) => void) => {
        cb([]);
        return jest.fn();
      }),
      retryFailedPhoto: jest.fn(async () => ""),
    },
    photoUploads: {
      watch: jest.fn((cb: (rows: unknown[]) => void) => {
        cb([]);
        return jest.fn();
      }),
    },
    // Never answers: the cashier home stays on `Loading shift` with only Sign out,
    // as the route tests of #24 expect (the gate has an Open shift button, #34).
    shifts: {
      watchCurrent: jest.fn(() => jest.fn()),
      current: jest.fn(async () => null),
    },
  };
  const layerCreated = jest.fn();
  const service = createAuthService({
    client,
    store,
    onAdminSignOut: opts.onAdminSignOut,
    createDataLayer: (session) => {
      layerCreated(session);
      return opts.dataLayer ?? (layer as unknown as DataLayerPort);
    },
    now: () => clock.ms,
  });
  return { clock, store, client, layer, layerCreated, service };
}

export const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
