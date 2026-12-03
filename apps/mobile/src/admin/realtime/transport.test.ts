import type { RealtimeClientOptions } from "@supabase/realtime-js";
import {
  REALTIME_HEARTBEAT_MS,
  REALTIME_HEARTBEAT_REPLY_MS,
} from "../constants";
import {
  buildClientOptions,
  createRealtimeTransport,
  reconnectDelayMs,
  REALTIME_TABLES,
  type ChannelLike,
  type ClientLike,
} from "./transport";

// ---- a fake package client -------------------------------------------------

interface FakeClient extends ClientLike {
  options: RealtimeClientOptions;
  bindings: Array<{ type: string; filter: Record<string, unknown> }>;
  /** Callbacks of `.on(...)`, in order. */
  callbacks: Array<(payload?: unknown) => void>;
  status: ((status: string) => void) | null;
  topics: string[];
  closed: boolean;
  /** Reports a heartbeat status as the package would. */
  heartbeat(status: string): void;
  /** Delivers a change event with a payload that must never be read. */
  event(payload: unknown): void;
}

function setup(token: () => Promise<string> = async () => "user-token") {
  const clients: FakeClient[] = [];
  const transport = createRealtimeTransport({
    supabaseUrl: "http://127.0.0.1:54321/",
    supabaseAnonKey: "anon-key",
    getAccessToken: token,
    createClient: (endpoint, options) => {
      expect(endpoint).toBe("http://127.0.0.1:54321/realtime/v1");
      const client: FakeClient = {
        options,
        bindings: [],
        callbacks: [],
        status: null,
        topics: [],
        closed: false,
        channel(topic) {
          client.topics.push(topic);
          const channel: ChannelLike = {
            on(type, filter, callback) {
              client.bindings.push({ type, filter });
              client.callbacks.push(callback);
              return channel;
            },
            subscribe(cb) {
              client.status = cb;
              return channel;
            },
          };
          return channel;
        },
        setAuth: async () => undefined,
        removeAllChannels: async () => [],
        disconnect: async () => {
          client.closed = true;
          return "ok";
        },
        heartbeat: (s) =>
          (options.heartbeatCallback as (status: string) => void | undefined)?.(
            s,
          ),
        // One change reaches one binding, as on the wire.
        event: (payload) => client.callbacks[0]?.(payload),
      };
      clients.push(client);
      return client;
    },
  });
  return { transport, clients };
}

/** Lets the pending `setAuth` of the transport resolve, so the channel is subscribed. */
const ready = () => flush();

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("reconnect delays", () => {
  it("are 1, 2, 4, 8, 16 then 30 s, capped and never faster", async () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20, 1000].map(reconnectDelayMs)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000,
    ]);
    expect(reconnectDelayMs(0)).toBe(1000);
  });
});

describe("client options", () => {
  it("sets the heartbeat and the reconnect delays and does not disable them", async () => {
    const o = buildClientOptions({
      supabaseAnonKey: "anon-key",
      accessToken: async () => "t",
      heartbeatCallback: () => {},
    });
    expect(o.heartbeatIntervalMs).toBe(25_000);
    expect(REALTIME_HEARTBEAT_MS).toBe(25_000);
    expect(o.reconnectAfterMs).toBe(reconnectDelayMs);
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => o.reconnectAfterMs?.(n))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    // No logger and no log level: the package logs nothing.
    expect(o.logger).toBeUndefined();
    expect(o.logLevel).toBeUndefined();
    expect(o.worker).toBeUndefined();
    expect(await o.accessToken?.()).toBe("t");
  });
});

describe("the channel", () => {
  it("is one unfiltered postgres_changes channel on the two tables", async () => {
    const { transport, clients } = setup();
    transport.subscribe(() => {});
    expect(clients).toHaveLength(1);
    const c = clients[0]!;
    expect(c.topics).toHaveLength(1);
    expect(c.bindings).toEqual(
      REALTIME_TABLES.map((table) => ({
        type: "postgres_changes",
        filter: { event: "*", schema: "public", table },
      })),
    );
    expect(REALTIME_TABLES).toEqual(["purchase_submissions", "flags"]);
    for (const b of c.bindings) expect("filter" in b.filter).toBe(false);
  });

  it("authenticates with the user's token, not the anon key", async () => {
    const { transport, clients } = setup(async () => "user-token");
    transport.subscribe(() => {});
    const o = clients[0]!.options;
    expect(await o.accessToken?.()).toBe("user-token");
    expect(JSON.stringify(o.params)).not.toContain("user-token");
    // The anon key is only the project key of the connect URL.
    expect(o.params).toEqual({ apikey: "anon-key" });
  });

  it("a signal carries no data to the listener", async () => {
    const { transport, clients } = setup();
    const onSignal = jest.fn();
    transport.subscribe(onSignal);
    await ready();
    clients[0]!.event({ new: { unit_cost: 1250, photo_path: "p/x.jpg" } });
    expect(onSignal).toHaveBeenCalledTimes(1);
    expect(onSignal.mock.calls[0]).toEqual([]);
  });

  it("joins only after the user's token is applied, never with the anon key alone", async () => {
    const { transport, clients } = setup();
    transport.subscribe(() => {});
    // Nothing is joined before the token is on the client.
    expect(clients[0]!.status).toBeNull();
    await ready();
    expect(clients[0]!.status).not.toBeNull();
  });

  it("an event the user may not read (errors, no row) is not a signal and counts as down", async () => {
    const { transport, clients } = setup();
    const onSignal = jest.fn();
    const seen: boolean[] = [];
    transport.subscribe(onSignal, (c) => seen.push(c));
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    clients[0]!.event({ errors: ["Error 401: Unauthorized"] });
    expect(onSignal).not.toHaveBeenCalled();
    expect(seen).toEqual([true, false]);
  });

  it("reports connected on SUBSCRIBED; an error, a timeout or a close is down and rebuilds after 1 s", async () => {
    const { transport, clients } = setup();
    const seen: boolean[] = [];
    transport.subscribe(
      () => {},
      (c) => seen.push(c),
    );
    for (const [i, status] of [
      "CHANNEL_ERROR",
      "TIMED_OUT",
      "CLOSED",
    ].entries()) {
      await ready();
      clients[i]!.status?.("SUBSCRIBED");
      clients[i]!.status?.(status);
      await ready();
      expect(clients[i]!.closed).toBe(true);
      jest.advanceTimersByTime(1000);
      expect(clients).toHaveLength(i + 2);
    }
    expect(seen).toEqual([true, false, true, false, true, false]);
  });
});

describe("sockets", () => {
  it("one socket for any number of listeners, none after the last leaves", async () => {
    const { transport, clients } = setup();
    const a = transport.subscribe(() => {});
    const b = transport.subscribe(() => {});
    expect(clients).toHaveLength(1);
    expect(transport.openSockets()).toBe(1);
    a();
    expect(clients[0]!.closed).toBe(false);
    b();
    await flush();
    expect(clients[0]!.closed).toBe(true);
    expect(transport.openSockets()).toBe(0);
    // Unsubscribing twice is harmless.
    b();
  });

  it("closeAll closes the socket, tells the listeners and drops them", async () => {
    const { transport, clients } = setup();
    const onSignal = jest.fn();
    const seen: boolean[] = [];
    transport.subscribe(onSignal, (c) => seen.push(c));
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    transport.closeAll();
    await flush();
    expect(seen).toEqual([true, false]);
    expect(transport.openSockets()).toBe(0);
    clients[0]!.event({});
    expect(onSignal).not.toHaveBeenCalled();
  });

  it("a token that cannot be had closes the socket and reports not connected", async () => {
    const { transport, clients } = setup(async () => {
      throw new Error("Signed out");
    });
    const seen: boolean[] = [];
    transport.subscribe(
      () => {},
      (c) => seen.push(c),
    );
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    expect(await clients[0]!.options.accessToken?.()).toBeNull();
    await flush();
    expect(seen).toEqual([true, false]);
    expect(transport.openSockets()).toBe(0);
  });

  it("a late listener hears that the socket is already connected", async () => {
    const { transport, clients } = setup();
    transport.subscribe(() => {});
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    const late: boolean[] = [];
    transport.subscribe(
      () => {},
      (c) => late.push(c),
    );
    expect(late).toEqual([true]);
  });

  it("a failing factory throws to the caller and leaves no socket", async () => {
    const transport = createRealtimeTransport({
      supabaseUrl: "http://x",
      supabaseAnonKey: "k",
      getAccessToken: async () => "t",
      createClient: () => {
        throw new Error("no WebSocket");
      },
    });
    expect(() => transport.subscribe(() => {})).toThrow();
    expect(transport.openSockets()).toBe(0);
  });
});

describe("heartbeat", () => {
  it("no reply within 10 s counts as down, then a new client after 1, 2, 4 s", async () => {
    const { transport, clients } = setup();
    const seen: boolean[] = [];
    transport.subscribe(
      () => {},
      (c) => seen.push(c),
    );
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    clients[0]!.heartbeat("sent");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_REPLY_MS - 1);
    expect(seen).toEqual([true]);
    jest.advanceTimersByTime(1);
    await flush();
    expect(seen).toEqual([true, false]);
    expect(clients[0]!.closed).toBe(true);
    expect(clients).toHaveLength(1);
    jest.advanceTimersByTime(999);
    expect(clients).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(clients).toHaveLength(2);
    // The second client also gets no reply: the wait doubles.
    clients[1]!.heartbeat("sent");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_REPLY_MS);
    jest.advanceTimersByTime(1999);
    expect(clients).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(clients).toHaveLength(3);
    // It connects: the wait starts again at 1 s.
    await ready();
    clients[2]!.status?.("SUBSCRIBED");
    expect(seen.at(-1)).toBe(true);
    clients[2]!.heartbeat("sent");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_REPLY_MS);
    jest.advanceTimersByTime(1000);
    expect(clients).toHaveLength(4);
    transport.closeAll();
    await flush();
    expect(transport.openSockets()).toBe(0);
  });

  it("a reply in time keeps the socket", async () => {
    const { transport, clients } = setup();
    transport.subscribe(() => {});
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    clients[0]!.heartbeat("sent");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_REPLY_MS - 1);
    clients[0]!.heartbeat("ok");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_MS);
    expect(clients).toHaveLength(1);
    expect(clients[0]!.closed).toBe(false);
  });

  it("leaving while a reconnect is waiting cancels it", async () => {
    const { transport, clients } = setup();
    const off = transport.subscribe(() => {});
    await ready();
    clients[0]!.heartbeat("sent");
    jest.advanceTimersByTime(REALTIME_HEARTBEAT_REPLY_MS);
    off();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(clients).toHaveLength(1);
    expect(transport.openSockets()).toBe(0);
  });
});

describe("logging", () => {
  it("writes nothing to the console through connect, events, errors and close", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (m) => jest.spyOn(console, m).mockImplementation(() => {}),
    );
    const { transport, clients } = setup(async () => {
      throw new Error("jwt secret-token-value");
    });
    transport.subscribe(() => {});
    await ready();
    clients[0]!.status?.("SUBSCRIBED");
    clients[0]!.event({ new: { unit_cost: 1250, gps: "5.6,-0.2" } });
    await clients[0]!.options.accessToken?.();
    clients[0]!.heartbeat("sent");
    transport.closeAll();
    await flush();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });
});
