import { act, renderRouter, screen } from "expo-router/testing-library";
import { AppState, Text } from "react-native";
import { useState } from "react";
import { getAdminApi, setAdminApiForTests } from "../../runtime";
import type { AdminApi, AdminResponse } from "../api";
import {
  APPROVALS_POLL_MS,
  FLAGS_POLL_MS,
  PUSH_SAFETY_POLL_MS,
} from "../constants";
import { useApprovalsQueue } from "../approvals/useApprovalsQueue";
import { useFlagList } from "../flags/useFlagList";
import type { PushSource } from "./push";

// ---- fakes -----------------------------------------------------------------

interface FakePush {
  source: PushSource;
  /** Listeners now subscribed. */
  open(): number;
  subscribes: number;
  signal(): void;
  connect(connected: boolean): void;
}

function fakePush(): FakePush {
  const subs = new Set<{
    onSignal: () => void;
    onConnected?: (c: boolean) => void;
  }>();
  const push: FakePush = {
    subscribes: 0,
    open: () => subs.size,
    signal: () => subs.forEach((s) => s.onSignal()),
    connect: (c) => subs.forEach((s) => s.onConnected?.(c)),
    source: {
      subscribe(onSignal, onConnected) {
        push.subscribes++;
        const s = { onSignal, onConnected };
        subs.add(s);
        return () => {
          subs.delete(s);
        };
      },
    },
  };
  return push;
}

const response = (status: number, body: unknown, range?: string) =>
  ({
    status,
    headers: {
      get: (n: string) =>
        n.toLowerCase() === "content-range" ? (range ?? null) : null,
    },
    text: async () => JSON.stringify(body),
  }) as AdminResponse;

const submission = (id: string) => ({
  id,
  mode: "melchior",
  quantity: 1,
  unit_cost: 100,
  total_paid: null,
  photo_path: null,
  buyer_id: "3f9a1c2e-1111-4222-8333-444455556666",
  captured_at: "2026-11-16T13:58:00+00:00",
  created_at: "2026-11-16T14:05:00.123456+00:00",
  items: {
    id: "item-1",
    name: "Tomato Paste",
    unit: "400g tin",
    barcode: null,
    created_by: null,
    creator: null,
    inventory_batches: [{ count: 1 }],
  },
});

const flagRow = (id: string) => ({
  id,
  type: "oversell",
  reference_type: "x",
  reference_id: `ref-${id}`,
  details: { missing_quantity: 3 },
  status: "open",
  resolved_by: null,
  resolved_at: null,
  resolution_note: null,
  created_at: "2026-11-16T10:01:00+00:00",
});

interface Server {
  queue: ReturnType<typeof submission>[];
  flags: ReturnType<typeof flagRow>[];
  hold: Promise<void> | null;
  requests: string[];
}

function install(): Server {
  const server: Server = { queue: [], flags: [], hold: null, requests: [] };
  const api = {
    request: jest.fn(async (_method: string, path: string) => {
      server.requests.push(path);
      const hold = server.hold;
      if (path.startsWith("purchase_submissions")) {
        const rows = server.queue.slice();
        if (hold) await hold;
        return response(
          200,
          rows,
          rows.length === 0 ? "*/0" : `0-${rows.length - 1}/${rows.length}`,
        );
      }
      const rows = server.flags.slice();
      if (hold) await hold;
      return response(200, rows);
    }),
  } as unknown as AdminApi;
  setAdminApiForTests(api);
  return server;
}

const queueCalls = (s: Server) =>
  s.requests.filter((r) => r.startsWith("purchase_submissions")).length;
const flagCalls = (s: Server) =>
  s.requests.filter((r) => r.startsWith("flags")).length;

const handlers: Array<(state: string) => void> = [];
let server: Server;
let reportError: jest.Mock;
let setOnline: (v: boolean) => void = () => {};

beforeEach(() => {
  jest.useFakeTimers();
  server = install();
  reportError = jest.fn();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_t, h) => {
    const handler = h as (state: string) => void;
    handlers.push(handler);
    return {
      remove: () => {
        const i = handlers.indexOf(handler);
        if (i >= 0) handlers.splice(i, 1);
      },
    };
  });
});

afterEach(() => {
  handlers.splice(0);
  setAdminApiForTests(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const settle = () => advance(0);
const appState = (s: string) =>
  act(async () => {
    handlers.slice().forEach((h) => h(s));
  });

function QueueProbe({ push }: { push: PushSource | null }) {
  const [online, set] = useState(true);
  setOnline = set;
  const queue = useApprovalsQueue({
    online,
    reportError,
    onVanished: () => {},
    push,
  });
  return (
    <Text testID="rows">
      {`${queue.phase}:${queue.rows.map((r) => r.id).join(",")}:${queue.refreshFailed ? "failed" : "ok"}`}
    </Text>
  );
}

function FlagProbe({ push }: { push: PushSource | null }) {
  const list = useFlagList({
    status: "open",
    type: null,
    enabled: true,
    poll: true,
    reportError,
    push,
  });
  return (
    <Text testID="rows">
      {`${list.phase}:${list.rows.map((r) => r.id).join(",")}:${list.refreshFailed ? "failed" : "ok"}`}
    </Text>
  );
}

async function mountQueue(push: PushSource | null) {
  await renderRouter({ index: () => <QueueProbe push={push} /> });
  await settle();
}
async function mountFlags(push: PushSource | null) {
  await renderRouter({ index: () => <FlagProbe push={push} /> });
  await settle();
}
const rows = () => screen.getByTestId("rows").props.children as string;

// ---- Part B: the approvals queue -------------------------------------------

describe("approvals queue with a push source", () => {
  it("with no source it polls every 10 s as before", async () => {
    await mountQueue(null);
    expect(queueCalls(server)).toBe(1);
    await advance(APPROVALS_POLL_MS);
    expect(queueCalls(server)).toBe(2);
  });

  it("a signal refreshes at once and the list comes only from the REST request", async () => {
    const push = fakePush();
    await mountQueue(push.source);
    expect(rows()).toBe("ready::ok");
    server.queue = [submission("s1")];
    await act(async () => push.signal());
    await settle();
    expect(queueCalls(server)).toBe(2);
    expect(rows()).toBe("ready:s1:ok");
  });

  it("50 signals during one refresh make at most 2 requests in total", async () => {
    const push = fakePush();
    await mountQueue(push.source);
    let release: () => void = () => {};
    server.hold = new Promise<void>((r) => (release = r));
    await act(async () => push.signal());
    await settle();
    await act(async () => {
      for (let i = 0; i < 49; i++) push.signal();
    });
    await settle();
    expect(queueCalls(server)).toBe(2);
    server.hold = null;
    release();
    await settle();
    expect(queueCalls(server)).toBe(3);
    await advance(1000);
    expect(queueCalls(server)).toBe(3);
  });

  it("50 signals during the first load make 2 requests, not 51", async () => {
    const push = fakePush();
    let release: () => void = () => {};
    server.hold = new Promise<void>((r) => (release = r));
    await mountQueue(push.source);
    expect(queueCalls(server)).toBe(1);
    await act(async () => {
      for (let i = 0; i < 50; i++) push.signal();
    });
    server.hold = null;
    release();
    await settle();
    expect(queueCalls(server)).toBe(2);
  });

  it("a signal while the app is in the background or offline starts nothing", async () => {
    const push = fakePush();
    await mountQueue(push.source);
    const before = queueCalls(server);
    await appState("background");
    expect(push.open()).toBe(0);
    await act(async () => push.signal());
    await settle();
    expect(queueCalls(server)).toBe(before);
    await appState("active");
    await settle();
    expect(queueCalls(server)).toBe(before + 1);
    expect(push.open()).toBe(1);

    await act(async () => setOnline(false));
    await settle();
    expect(push.open()).toBe(0);
    const offlineBase = queueCalls(server);
    await act(async () => push.signal());
    await settle();
    expect(queueCalls(server)).toBe(offlineBase);
  });

  it("connected slows the poll to 60 s; down returns to 10 s with one refresh", async () => {
    const push = fakePush();
    await mountQueue(push.source);
    await act(async () => push.connect(true));
    await settle();
    const base = queueCalls(server);
    await advance(PUSH_SAFETY_POLL_MS - 1000);
    expect(queueCalls(server)).toBe(base);
    await advance(1000);
    expect(queueCalls(server)).toBe(base + 1);

    await act(async () => push.connect(false));
    await settle();
    expect(queueCalls(server)).toBe(base + 2);
    await advance(APPROVALS_POLL_MS);
    expect(queueCalls(server)).toBe(base + 3);
    // Connected again: one refresh at once, then 60 s.
    await act(async () => push.connect(true));
    await settle();
    expect(queueCalls(server)).toBe(base + 4);
    await advance(APPROVALS_POLL_MS * 3);
    expect(queueCalls(server)).toBe(base + 4);
  });

  it("a source that throws, never connects or never signals leaves the 10 s poll and no error", async () => {
    const throwing: PushSource = {
      subscribe() {
        throw new Error("boom");
      },
    };
    await mountQueue(throwing);
    await advance(APPROVALS_POLL_MS);
    expect(queueCalls(server)).toBe(2);
    expect(rows()).toBe("ready::ok");
    expect(reportError).not.toHaveBeenCalled();

    const silent = fakePush();
    await renderRouter({ index: () => <QueueProbe push={silent.source} /> });
    await settle();
    await advance(APPROVALS_POLL_MS);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("a signal whose refresh fails shows the usual could-not-refresh state", async () => {
    const push = fakePush();
    await mountQueue(push.source);
    (
      getAdminApi() as unknown as { request: jest.Mock }
    ).request.mockRejectedValueOnce(new Error("x"));
    await act(async () => push.signal());
    await settle();
    expect(rows()).toBe("ready::failed");
  });
});

// ---- Part B: the Open flags list -------------------------------------------

describe("Open flags list with a push source", () => {
  it("a signal refreshes at once and rows come from REST only", async () => {
    const push = fakePush();
    await mountFlags(push.source);
    expect(rows()).toBe("ready::ok");
    server.flags = [flagRow("f1")];
    await act(async () => push.signal());
    await settle();
    expect(flagCalls(server)).toBe(2);
    expect(rows()).toBe("ready:f1:ok");
  });

  it("50 signals during one refresh make at most 2 requests in total", async () => {
    const push = fakePush();
    await mountFlags(push.source);
    let release: () => void = () => {};
    server.hold = new Promise<void>((r) => (release = r));
    await act(async () => push.signal());
    await settle();
    await act(async () => {
      for (let i = 0; i < 49; i++) push.signal();
    });
    await settle();
    expect(flagCalls(server)).toBe(2);
    server.hold = null;
    release();
    await settle();
    expect(flagCalls(server)).toBe(3);
    await advance(1000);
    expect(flagCalls(server)).toBe(3);
  });

  it("connected slows the poll to 60 s; down returns to 10 s with one refresh", async () => {
    const push = fakePush();
    await mountFlags(push.source);
    await act(async () => push.connect(true));
    await settle();
    const base = flagCalls(server);
    await advance(PUSH_SAFETY_POLL_MS - 1000);
    expect(flagCalls(server)).toBe(base);
    await advance(1000);
    expect(flagCalls(server)).toBe(base + 1);
    await act(async () => push.connect(false));
    await settle();
    expect(flagCalls(server)).toBe(base + 2);
    await advance(FLAGS_POLL_MS);
    expect(flagCalls(server)).toBe(base + 3);
  });

  it("a source that throws leaves the 10 s poll and no error", async () => {
    await mountFlags({
      subscribe() {
        throw new Error("boom");
      },
    });
    await advance(FLAGS_POLL_MS);
    expect(flagCalls(server)).toBe(2);
    expect(rows()).toBe("ready::ok");
    expect(reportError).not.toHaveBeenCalled();
  });
});
