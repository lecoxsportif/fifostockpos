import {
  RealtimeClient,
  type RealtimeClientOptions,
} from "@supabase/realtime-js";
import {
  REALTIME_HEARTBEAT_MS,
  REALTIME_HEARTBEAT_REPLY_MS,
  REALTIME_RECONNECT_FIRST_MS,
  REALTIME_RECONNECT_MAX_MS,
} from "../constants";
import type { PushSource } from "./push";

/** The tables whose changes signal a refresh. Both are in the `supabase_realtime` publication. */
export const REALTIME_TABLES = ["purchase_submissions", "flags"] as const;
export const REALTIME_TOPIC = "admin-lists";

/** Delay before reconnect attempt `tries` (1, 2, 3 ...): 1, 2, 4, 8, 16, then 30 s, never faster. */
export function reconnectDelayMs(tries: number): number {
  const n = Math.max(1, Math.floor(tries));
  return Math.min(
    REALTIME_RECONNECT_FIRST_MS * 2 ** Math.min(n - 1, 10),
    REALTIME_RECONNECT_MAX_MS,
  );
}

/** The parts of the package's channel that the transport uses. */
export interface ChannelLike {
  on(
    type: "postgres_changes",
    filter: { event: "*"; schema: "public"; table: string },
    callback: (payload?: unknown) => void,
  ): ChannelLike;
  subscribe(callback: (status: string) => void): unknown;
}

/** The parts of the package's client that the transport uses. */
export interface ClientLike {
  channel(
    topic: string,
    params?: { config: { postgres_changes_options: { wait: boolean } } },
  ): ChannelLike;
  /** Reads the token from the `accessToken` option and applies it to the socket. */
  setAuth(): Promise<unknown>;
  removeAllChannels(): Promise<unknown>;
  disconnect(): Promise<unknown>;
}

export type ClientFactory = (
  endpoint: string,
  options: RealtimeClientOptions,
) => ClientLike;

const defaultFactory: ClientFactory = (endpoint, options) =>
  new RealtimeClient(endpoint, options) as unknown as ClientLike;

export interface TransportOptions {
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** The signed-in user's token, the same source as the REST helper. */
  getAccessToken: () => Promise<string>;
  createClient?: ClientFactory;
}

/** Heartbeat status as the package reports it. */
type HeartbeatStatus = "sent" | "ok" | "error" | "timeout" | "disconnected";

/**
 * Builds the package options. No `logger` is given, so the package logs nothing; the token is
 * read per connect and heartbeat, so a refreshed token reaches the socket without a rebuild.
 */
export function buildClientOptions(o: {
  supabaseAnonKey: string;
  accessToken: () => Promise<string | null>;
  heartbeatCallback: (status: HeartbeatStatus) => void;
}): RealtimeClientOptions {
  return {
    params: { apikey: o.supabaseAnonKey },
    heartbeatIntervalMs: REALTIME_HEARTBEAT_MS,
    reconnectAfterMs: reconnectDelayMs,
    accessToken: o.accessToken,
    heartbeatCallback: (status) =>
      o.heartbeatCallback(status as HeartbeatStatus),
  };
}

export interface RealtimeTransport extends PushSource {
  /** Closes the socket and forgets every listener (sign-out). */
  closeAll(): void;
  /** Clients that were created and not yet disconnected. */
  openSockets(): number;
}

interface Listener {
  onSignal: () => void;
  onConnected?: (connected: boolean) => void;
}

/**
 * One shared socket with one unfiltered `postgres_changes` channel. It opens with the first
 * listener and closes with the last. A change only ever tells the listeners that something
 * happened: the event is never read, stored or logged.
 */
export function createRealtimeTransport(
  opts: TransportOptions,
): RealtimeTransport {
  const factory = opts.createClient ?? defaultFactory;
  const endpoint = `${opts.supabaseUrl.replace(/\/+$/, "")}/realtime/v1`;
  const listeners = new Set<Listener>();
  let client: ClientLike | null = null;
  let generation = 0;
  let connected = false;
  let attempts = 0;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let rebuild: ReturnType<typeof setTimeout> | null = null;
  let sockets = 0;

  const each = (fn: (l: Listener) => void) => {
    for (const l of [...listeners]) {
      try {
        fn(l);
      } catch {
        // a listener's failure never reaches the socket
      }
    }
  };

  const setConnected = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    each((l) => l.onConnected?.(next));
  };

  const clearTimers = () => {
    if (watchdog) clearTimeout(watchdog);
    if (rebuild) clearTimeout(rebuild);
    watchdog = null;
    rebuild = null;
  };

  /** Drops the client: leaves the channel, then closes the socket, then counts it closed. */
  const dispose = () => {
    const c = client;
    client = null;
    generation++;
    clearTimers();
    setConnected(false);
    if (!c) return;
    void c
      .removeAllChannels()
      .catch(() => undefined)
      .then(() => c.disconnect())
      .catch(() => undefined)
      .then(() => {
        sockets--;
      });
  };

  const open = () => {
    const mine = ++generation;
    const accessToken = async (): Promise<string | null> => {
      try {
        return await opts.getAccessToken();
      } catch {
        // Signed out or the refresh failed: no socket without a token. The screen polls.
        void Promise.resolve().then(() => {
          if (mine === generation) dispose();
        });
        return null;
      }
    };
    const heartbeatCallback = (status: HeartbeatStatus) => {
      if (mine !== generation) return;
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      if (status === "sent") {
        watchdog = setTimeout(() => {
          watchdog = null;
          restart(mine);
        }, REALTIME_HEARTBEAT_REPLY_MS);
      } else if (status === "timeout" || status === "disconnected") {
        setConnected(false);
      }
    };
    const c = factory(
      endpoint,
      buildClientOptions({
        supabaseAnonKey: opts.supabaseAnonKey,
        accessToken,
        heartbeatCallback,
      }),
    );
    sockets++;
    client = c;
    // Only the presence of `errors` is looked at, never the data. Realtime answers a change the
    // user may not read (RLS) with `errors` and no row, then errors the channel: that is the
    // join refused, not a change, so it counts as down and the screen polls.
    const signal = (payload?: unknown) => {
      if (mine !== generation) return;
      if (
        typeof payload === "object" &&
        payload !== null &&
        "errors" in payload &&
        (payload as { errors?: unknown }).errors
      ) {
        setConnected(false);
        return;
      }
      each((l) => l.onSignal());
    };
    // `wait`: SUBSCRIBED only once the server confirms the table subscription, so "connected"
    // never precedes a change that would be missed.
    let channel = c.channel(REALTIME_TOPIC, {
      config: { postgres_changes_options: { wait: true } },
    });
    for (const table of REALTIME_TABLES)
      channel = channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        signal,
      );
    // The token must be on the client before the join: a join sent first would carry the anon
    // key only, and Realtime would then refuse every event (401).
    void c
      .setAuth()
      .then(() => {
        if (mine !== generation) return;
        channel.subscribe((status) => {
          if (mine !== generation) return;
          if (status === "SUBSCRIBED") {
            attempts = 0;
            setConnected(true);
          } else {
            // The channel or the socket went down. A fresh client (token first, then join)
            // is built after the backoff delay instead of trusting the package's rejoin.
            setConnected(false);
            restart(mine);
          }
        });
      })
      .catch(() => {
        if (mine === generation) dispose();
      });
  };

  /** No heartbeat reply: down at once; a new client is built after the next backoff delay. */
  function restart(mine: number) {
    if (mine !== generation || listeners.size === 0) return;
    dispose();
    attempts++;
    rebuild = setTimeout(() => {
      rebuild = null;
      if (listeners.size === 0 || client !== null) return;
      try {
        open();
      } catch {
        restart(generation);
      }
    }, reconnectDelayMs(attempts));
  }

  return {
    subscribe(onSignal, onConnected) {
      const l: Listener = { onSignal, onConnected };
      listeners.add(l);
      if (listeners.size === 1 && client === null && rebuild === null) {
        try {
          attempts = 0;
          open();
        } catch (e) {
          listeners.delete(l);
          dispose();
          throw e;
        }
      } else if (connected) onConnected?.(true);
      return () => {
        if (!listeners.delete(l)) return;
        if (listeners.size === 0) {
          attempts = 0;
          dispose();
        }
      };
    },
    closeAll() {
      const all = [...listeners];
      listeners.clear();
      dispose();
      for (const l of all) {
        try {
          l.onConnected?.(false);
        } catch {
          // ignore
        }
      }
    },
    openSockets: () => sockets,
  };
}
