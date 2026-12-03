// Realtime check for the mobile Admin lists (#165), against the local Supabase stack.
// Run with `pnpm test:realtime` after `supabase start` and `supabase db reset`.
//
// It drives the real transport of the app (apps/mobile/src/admin/realtime/transport.ts, the real
// @supabase/realtime-js 2.119.1 and the real Realtime container) with a real Admin token. A signal
// is answered the way the screens answer it: one REST read of the list with the user's own
// token, coalesced to one request at a time. What is measured is the time from the committed
// change (psql, or a second Admin session over REST) to the moment that REST read lists it, or
// stops listing it. Every figure is printed, and each must be under 2000 ms.
// Also checked: a Buyer token gets no signal for another buyer's submission (Realtime refuses the event and the transport reports not connected), a DELETE signals,
// and after the Realtime container is stopped and started the transport reports not connected
// and then connected again, and a change made afterwards is seen.
//
// It refuses to run unless the API is the local stack. Rows it creates use fresh ids and are
// removed again, except what an approval leaves (a batch, an audit row), which `supabase db reset`
// clears, as in the other end-to-end scripts.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createRealtimeTransport,
  type RealtimeTransport,
} from "../apps/mobile/src/admin/realtime/transport";

const ROOT = new URL("..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
const LIMIT_MS = 2000;
const RUNS = 5;

// ---- the local stack and its guard -------------------------------------------

const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(
  read("supabase/config.toml"),
)?.[1];
const DB_CONTAINER = `supabase_db_${projectId}`;
const REALTIME_CONTAINER = `supabase_realtime_${projectId}`;

function stackEnv(): { API_URL: string; ANON_KEY: string } {
  const out = execFileSync("supabase", ["status", "-o", "env"], {
    encoding: "utf8",
    shell: true,
  });
  const env: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const m = /^([A-Z_0-9]+)="?(.*?)"?$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }
  const url = new URL(env.API_URL ?? "http://invalid");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error("realtime-e2e refuses to run: API_URL is not local");
  if (!env.ANON_KEY) throw new Error("ANON_KEY is not in supabase status");
  return { API_URL: env.API_URL!, ANON_KEY: env.ANON_KEY };
}

const { API_URL, ANON_KEY } = stackEnv();

const psql = (sql: string) =>
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      DB_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
    ],
    { encoding: "utf8", input: sql },
  ).trim();

const accounts: Record<string, { email: string; password: string }> = {};
for (const m of read("README.md").matchAll(
  /^\|\s*(Admin|Buyer 2|Buyer)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm,
))
  accounts[m[1]!.toLowerCase().replace(" ", "")] = {
    email: m[2]!,
    password: m[3]!,
  };

async function signIn(who: string): Promise<{ token: string; id: string }> {
  const a = accounts[who]!;
  const res = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: a.email, password: a.password }),
  });
  const json = (await res.json()) as {
    access_token: string;
    user: { id: string };
  };
  if (!res.ok) throw new Error(`sign-in of ${who} failed: ${res.status}`);
  return { token: json.access_token, id: json.user.id };
}

const rest = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${API_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: ANON_KEY,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// ---- a screen: the transport plus one coalesced REST refresh per signal -------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Screen {
  ids(): Set<string>;
  signals(): number;
  connected(): boolean;
  /** Resolves with the ms until `until` held after `from`, or throws after `LIMIT_MS * 3`. */
  waitFor(until: () => boolean, from: number): Promise<number>;
  stop(): void;
}

function openScreen(
  transport: RealtimeTransport,
  list: () => Promise<string[]>,
): Screen {
  let ids = new Set<string>();
  let signals = 0;
  let connected = false;
  let running = false;
  let dirty = false;
  let stopped = false;
  const refresh = async () => {
    if (running) {
      dirty = true;
      return;
    }
    running = true;
    try {
      ids = new Set(await list());
    } finally {
      running = false;
      if (dirty && !stopped) {
        dirty = false;
        void refresh();
      }
    }
  };
  const off = transport.subscribe(
    () => {
      signals++;
      void refresh();
    },
    (c) => {
      connected = c;
      // The hooks refresh once at once when it connects.
      if (c) void refresh();
    },
  );
  return {
    ids: () => ids,
    signals: () => signals,
    connected: () => connected,
    async waitFor(until, from) {
      const end = from + LIMIT_MS * 3;
      while (Date.now() < end) {
        if (until()) return Date.now() - from;
        await sleep(10);
      }
      throw new Error("timed out waiting for the list to change");
    },
    stop() {
      stopped = true;
      off();
    },
  };
}

const waitConnected = async (s: Screen, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !s.connected()) await sleep(25);
  expect(s.connected()).toBe(true);
};

/** The socket is closed (leave sent, then disconnected) within 2 s of the last listener going. */
const untilClosed = async (t: RealtimeTransport) => {
  const from = Date.now();
  while (t.openSockets() > 0 && Date.now() - from < 5000) await sleep(20);
  console.log(
    `socket closed ${Date.now() - from} ms after the last listener left`,
  );
  expect(t.openSockets()).toBe(0);
  expect(Date.now() - from).toBeLessThan(LIMIT_MS);
};

const stats = (label: string, times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  const line = `${label}: ${times.join(", ")} ms (max ${sorted.at(-1)}, median ${sorted[Math.floor(sorted.length / 2)]})`;
  console.log(line);
  expect(sorted.at(-1)!).toBeLessThan(LIMIT_MS);
};

// ---- the checks ----------------------------------------------------------------

let admin: { token: string; id: string };
let buyer: { token: string; id: string };
let buyer2: { token: string; id: string };
let transport: RealtimeTransport;
let queue: Screen;
let flagsScreen: Screen;
const item = randomUUID();
const flagRef = () => randomUUID();

const pendingIds = async () => {
  const res = await rest(
    admin.token,
    "GET",
    "purchase_submissions?select=id&status=eq.pending&order=created_at.asc&limit=1000",
  );
  return ((await res.json()) as { id: string }[]).map((r) => r.id);
};
const openFlagIds = async () => {
  const res = await rest(
    admin.token,
    "GET",
    "flags?select=id&status=eq.open&order=created_at.desc&limit=1000",
  );
  return ((await res.json()) as { id: string }[]).map((r) => r.id);
};

const insertSubmission = (id: string, buyerId = admin.id) =>
  psql(
    `insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at)
     values ('${id}', 'melchior', '${item}', 10, 400, '${buyerId}', now());`,
  );
const insertFlag = (id: string) =>
  psql(
    `insert into public.flags (id, type, reference_type, reference_id, details)
     values ('${id}', 'oversell', 'sale_line', '${flagRef()}', '{"missing_quantity": 1}');`,
  );

beforeAll(async () => {
  admin = await signIn("admin");
  buyer = await signIn("buyer");
  buyer2 = await signIn("buyer2");
  psql(
    `insert into public.items (id, name, unit, reorder_threshold, target_stock)
     values ('${item}', 'E2E realtime ${item.slice(0, 8)}', 'tin', 1, 10);`,
  );
  transport = createRealtimeTransport({
    supabaseUrl: API_URL,
    supabaseAnonKey: ANON_KEY,
    getAccessToken: async () => admin.token,
  });
  // One transport, two screens: one socket, one channel.
  queue = openScreen(transport, pendingIds);
  flagsScreen = openScreen(transport, openFlagIds);
  await waitConnected(queue);
  expect(transport.openSockets()).toBe(1);
}, 60_000);

afterAll(async () => {
  queue?.stop();
  flagsScreen?.stop();
  await sleep(200);
  // flags is append-only: the flags this run made stay until `supabase db reset`.
  psql(
    `delete from public.purchase_submissions where item_id = '${item}' and status = 'pending';`,
  );
  await untilClosed(transport);
});

describe("realtime lists on the local stack", () => {
  test("a pending submission inserted with psql appears within 2 s", async () => {
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const id = randomUUID();
      insertSubmission(id);
      const from = Date.now();
      times.push(await queue.waitFor(() => queue.ids().has(id), from));
    }
    stats("submission appears", times);
  }, 60_000);

  test("a pending submission rejected or approved from another session drops within 2 s", async () => {
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const id = randomUUID();
      insertSubmission(id);
      await queue.waitFor(() => queue.ids().has(id), Date.now());
      const res = await rest(admin.token, "POST", "rpc/reject_submission", {
        submission_id: id,
        reason: "e2e",
      });
      expect(res.status).toBe(204);
      const from = Date.now();
      times.push(await queue.waitFor(() => !queue.ids().has(id), from));
    }
    stats("submission rejected drops", times);

    const approved: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const id = randomUUID();
      insertSubmission(id);
      await queue.waitFor(() => queue.ids().has(id), Date.now());
      const res = await rest(admin.token, "POST", "rpc/approve_submission", {
        submission_id: id,
        selling_price: 500,
      });
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      const from = Date.now();
      approved.push(await queue.waitFor(() => !queue.ids().has(id), from));
    }
    stats("submission approved drops", approved);
  }, 90_000);

  test("a flag inserted appears and a flag resolved drops, within 2 s", async () => {
    const appears: number[] = [];
    const drops: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const id = randomUUID();
      insertFlag(id);
      let from = Date.now();
      appears.push(
        await flagsScreen.waitFor(() => flagsScreen.ids().has(id), from),
      );
      const res = await rest(admin.token, "POST", "rpc/resolve_flag", {
        flag_id: id,
        note: "e2e",
      });
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      from = Date.now();
      drops.push(
        await flagsScreen.waitFor(() => !flagsScreen.ids().has(id), from),
      );
    }
    stats("flag appears", appears);
    stats("flag resolved drops", drops);
  }, 90_000);

  test("a DELETE is a signal too", async () => {
    // flags is append-only, so a pending submission stands in for the DELETE event.
    const id = randomUUID();
    insertSubmission(id);
    await queue.waitFor(() => queue.ids().has(id), Date.now());
    psql(`delete from public.purchase_submissions where id = '${id}';`);
    const from = Date.now();
    const ms = await queue.waitFor(() => !queue.ids().has(id), from);
    stats("submission deleted drops", [ms]);
  }, 30_000);

  test("a Buyer token receives nothing for another buyer's submission", async () => {
    const buyerTransport = createRealtimeTransport({
      supabaseUrl: API_URL,
      supabaseAnonKey: ANON_KEY,
      getAccessToken: async () => buyer.token,
    });
    const seen = openScreen(buyerTransport, async () => []);
    await waitConnected(seen);
    const id = randomUUID();
    const before = seen.signals();
    const adminBefore = queue.signals();
    insertSubmission(id, buyer2.id);
    // Control: the Admin socket does hear it.
    await queue.waitFor(() => queue.signals() > adminBefore, Date.now());
    await sleep(3000);
    expect(seen.signals()).toBe(before);
    seen.stop();
    await untilClosed(buyerTransport);
  }, 60_000);

  test("the Realtime container stopped: not connected, then connected again with a change seen", async () => {
    execFileSync("docker", ["stop", REALTIME_CONTAINER], { stdio: "ignore" });
    try {
      const downAt = Date.now();
      while (Date.now() - downAt < 45_000 && queue.connected()) await sleep(50);
      expect(queue.connected()).toBe(false);
      console.log(`reported not connected after ${Date.now() - downAt} ms`);
    } finally {
      execFileSync("docker", ["start", REALTIME_CONTAINER], {
        stdio: "ignore",
      });
    }
    const upAt = Date.now();
    while (Date.now() - upAt < 120_000 && !queue.connected()) await sleep(100);
    expect(queue.connected()).toBe(true);
    console.log(`connected again ${Date.now() - upAt} ms after start`);
    const id = randomUUID();
    insertSubmission(id);
    const ms = await queue.waitFor(() => queue.ids().has(id), Date.now());
    stats("submission appears after reconnect", [ms]);
  }, 240_000);
});
