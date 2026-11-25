import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ANDROID_CHANNEL_ID,
  createDeps,
  EXPO_BATCH_SIZE,
  handleLowStockPush,
  type ExpoMessage,
  type ExpoTicket,
  type OutboxRow,
  type PushDeps,
  type PushFetch,
} from "../supabase/functions/low-stock-push/push";

// The Edge Function low-stock-push (#61). Expo and PostgREST are faked: no network, no key.

const ROW: OutboxRow = {
  id: 7,
  title: "Low stock",
  body: "Tomato paste: 4 tin left (reorder at 5)",
  data: { route: "/admin/stock/alerts" },
  sent_at: null,
};

function fakeDeps(over: Partial<PushDeps> & { tokens?: string[] } = {}) {
  const sent: ExpoMessage[][] = [];
  const deleted: string[] = [];
  const marked: Record<string, unknown>[] = [];
  const deps: PushDeps = {
    loadOutbox: async (id) => (id === ROW.id ? ROW : null),
    loadTokens: async () => over.tokens ?? ["ExponentPushToken[one]"],
    deleteToken: async (t) => void deleted.push(t),
    markSent: async (_id, r) => void marked.push(r),
    send: async (m) => {
      sent.push(m);
      return m.map(() => ({ status: "ok" }) as ExpoTicket);
    },
    ...over,
  };
  return { deps, sent, deleted, marked };
}

describe("handleLowStockPush", () => {
  it.each([undefined, null, "7", 0, -1, 1.5, {}])(
    "rejects the outbox id %j",
    async (id) => {
      const { deps, sent } = fakeDeps();
      expect((await handleLowStockPush(id, deps)).status).toBe(400);
      expect(sent).toEqual([]);
    },
  );

  it("answers 404 for an unknown outbox row", async () => {
    const { deps, sent } = fakeDeps();
    expect((await handleLowStockPush(99, deps)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("sends the stored text to every token, with the channel and the route", async () => {
    const { deps, sent, marked } = fakeDeps({
      tokens: ["ExponentPushToken[a]", "ExponentPushToken[b]"],
    });
    const out = await handleLowStockPush(7, deps);
    expect(out.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].map((m) => m.to)).toEqual([
      "ExponentPushToken[a]",
      "ExponentPushToken[b]",
    ]);
    expect(sent[0][0]).toMatchObject({
      title: "Low stock",
      body: "Tomato paste: 4 tin left (reorder at 5)",
      data: { route: "/admin/stock/alerts" },
      channelId: ANDROID_CHANNEL_ID,
      priority: "high",
    });
    expect(marked).toEqual([
      { recipients: 2, sent: 2, removed: 0, errors: [] },
    ]);
  });

  it("shows no cost, price, margin or amount in what it sends", async () => {
    const { deps, sent } = fakeDeps();
    await handleLowStockPush(7, deps);
    expect(JSON.stringify(sent)).not.toMatch(/GHS|cost|price|margin|profit/i);
  });

  it("sends nothing twice: an already sent message is skipped", async () => {
    const { deps, sent, marked } = fakeDeps({
      loadOutbox: async () => ({ ...ROW, sent_at: "2026-11-25T10:00:00Z" }),
    });
    const out = await handleLowStockPush(7, deps);
    expect(out).toEqual({ status: 200, body: { skipped: "already sent" } });
    expect(sent).toEqual([]);
    expect(marked).toEqual([]);
  });

  it("sends to one device once even if its token is listed twice", async () => {
    const { deps, sent } = fakeDeps({
      tokens: ["ExponentPushToken[a]", "ExponentPushToken[a]"],
    });
    await handleLowStockPush(7, deps);
    expect(sent[0]).toHaveLength(1);
  });

  it("with no recipients sends nothing and records it", async () => {
    const { deps, sent, marked } = fakeDeps({ tokens: [] });
    const out = await handleLowStockPush(7, deps);
    expect(out.status).toBe(200);
    expect(sent).toEqual([]);
    expect(marked).toEqual([
      { recipients: 0, sent: 0, removed: 0, errors: [] },
    ]);
  });

  it("deletes a token the service reports as invalid and keeps the others", async () => {
    const { deps, deleted, marked } = fakeDeps({
      tokens: [
        "ExponentPushToken[good]",
        "ExponentPushToken[dead]",
        "ExponentPushToken[limited]",
      ],
      send: async () => [
        { status: "ok", id: "1" },
        {
          status: "error",
          message: "gone",
          details: { error: "DeviceNotRegistered" },
        },
        {
          status: "error",
          message: "slow down",
          details: { error: "MessageRateExceeded" },
        },
      ],
    });
    const out = await handleLowStockPush(7, deps);
    expect(out.status).toBe(200);
    expect(deleted).toEqual(["ExponentPushToken[dead]"]);
    expect(marked).toEqual([
      {
        recipients: 3,
        sent: 1,
        removed: 1,
        errors: ["MessageRateExceeded"],
      },
    ]);
  });

  it("answers 502 and does not mark the message sent when the service is down", async () => {
    const { deps, deleted, marked } = fakeDeps({
      send: async () => {
        throw new Error("connect ECONNREFUSED ExponentPushToken[secret]");
      },
    });
    const out = await handleLowStockPush(7, deps);
    expect(out.status).toBe(502);
    // The answer carries no message text of the error (it could hold a token or a key).
    expect(JSON.stringify(out.body)).not.toContain("ExponentPushToken");
    expect(marked).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it("answers 502 when the service answers with the wrong number of tickets", async () => {
    const { deps, marked } = fakeDeps({
      tokens: ["ExponentPushToken[a]", "ExponentPushToken[b]"],
      send: async () => [{ status: "ok" }],
    });
    expect((await handleLowStockPush(7, deps)).status).toBe(502);
    expect(marked).toEqual([]);
  });

  it("splits the recipients into requests of at most 100", async () => {
    const tokens = Array.from(
      { length: EXPO_BATCH_SIZE * 2 + 1 },
      (_, i) => `ExponentPushToken[t${i}]`,
    );
    const { deps, sent, marked } = fakeDeps({ tokens });
    await handleLowStockPush(7, deps);
    expect(sent.map((b) => b.length)).toEqual([100, 100, 1]);
    expect(marked[0]).toMatchObject({ recipients: 201, sent: 201 });
  });
});

describe("createDeps (PostgREST and Expo, over a fake fetch)", () => {
  const SERVICE_KEY = "service-key-for-the-test";
  const EXPO_TOKEN = "expo-access-token-for-the-test";

  function fakeFetch(answers: Record<string, unknown>) {
    const calls: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }[] = [];
    const fetch: PushFetch = async (url, init) => {
      calls.push({
        url,
        method: init.method,
        headers: init.headers,
        body: init.body,
      });
      const key = Object.keys(answers).find((k) => url.includes(k));
      const answer = key === undefined ? [] : answers[key];
      const status = answer instanceof Error ? 503 : 200;
      return {
        ok: status === 200,
        status,
        text: async () =>
          answer instanceof Error ? "" : JSON.stringify(answer),
      };
    };
    return { fetch, calls };
  }

  const make = (answers: Record<string, unknown>) => {
    const f = fakeFetch(answers);
    const deps = createDeps({
      fetch: f.fetch,
      supabaseUrl: "http://127.0.0.1:54321/",
      serviceKey: SERVICE_KEY,
      expoUrl: "http://expo.invalid/send",
      expoAccessToken: EXPO_TOKEN,
    });
    return { ...f, deps };
  };

  it("reads only the tokens of active Admins, with the service key", async () => {
    const { deps, calls } = make({
      "rest/v1/device_tokens": [
        { token: "ExponentPushToken[a]", profiles: {} },
      ],
    });
    expect(await deps.loadTokens()).toEqual(["ExponentPushToken[a]"]);
    expect(calls[0].url).toBe(
      "http://127.0.0.1:54321/rest/v1/device_tokens?select=token,profiles!inner(role,active)&profiles.role=eq.admin&profiles.active=eq.true",
    );
    expect(calls[0].headers.Authorization).toBe(`Bearer ${SERVICE_KEY}`);
  });

  it("reads one outbox row, deletes a token by value and marks a message sent", async () => {
    const { deps, calls } = make({ "push_outbox?id=eq.7&select": [ROW] });
    expect(await deps.loadOutbox(7)).toEqual(ROW);
    await deps.deleteToken("ExponentPushToken[x y]");
    await deps.markSent(7, { sent: 1 });
    expect(calls[1]).toMatchObject({ method: "DELETE" });
    expect(calls[1].url).toContain(
      "device_tokens?token=eq.ExponentPushToken%5Bx%20y%5D",
    );
    expect(calls[2]).toMatchObject({ method: "PATCH" });
    expect(calls[2].url).toContain("push_outbox?id=eq.7");
    expect(JSON.parse(calls[2].body ?? "{}")).toMatchObject({
      result: { sent: 1 },
    });
  });

  it("posts to Expo with the access token and never sends the service key there", async () => {
    const { deps, calls } = make({
      "expo.invalid": { data: [{ status: "ok", id: "x" }] },
    });
    const tickets = await deps.send([
      {
        to: "ExponentPushToken[a]",
        title: "Low stock",
        body: "x",
        data: {},
        sound: "default",
        priority: "high",
        channelId: ANDROID_CHANNEL_ID,
      },
    ]);
    expect(tickets).toEqual([{ status: "ok", id: "x" }]);
    expect(calls[0].url).toBe("http://expo.invalid/send");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${EXPO_TOKEN}`);
    expect(JSON.stringify(calls[0])).not.toContain(SERVICE_KEY);
  });

  it("rejects when Expo answers with an HTTP error", async () => {
    const { deps } = make({ "expo.invalid": new Error("down") });
    await expect(deps.send([])).rejects.toThrow(/HTTP 503/);
  });

  it("end to end: a dead token is deleted through PostgREST, a sale-side failure is impossible here", async () => {
    const answers: Record<string, unknown> = {
      "push_outbox?id=eq.7&select": [ROW],
      "device_tokens?select": [{ token: "ExponentPushToken[dead]" }],
      "expo.invalid": {
        data: [{ status: "error", details: { error: "DeviceNotRegistered" } }],
      },
    };
    const { deps, calls } = make(answers);
    const out = await handleLowStockPush(7, deps);
    expect(out.status).toBe(200);
    expect(
      calls.some(
        (c) =>
          c.method === "DELETE" &&
          c.url.endsWith("device_tokens?token=eq.ExponentPushToken%5Bdead%5D"),
      ),
    ).toBe(true);
  });
});

describe("the function files", () => {
  const index = readFileSync(
    new URL("../supabase/functions/low-stock-push/index.ts", import.meta.url),
    "utf8",
  );

  it("takes every key from the environment and holds no secret itself", () => {
    expect(index).toContain('Deno.env.get("LOW_STOCK_PUSH_SECRET")');
    expect(index).toContain('Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")');
    expect(index).not.toMatch(
      /eyJ[A-Za-z0-9_-]{20,}|sb_secret_|ExponentPushToken\[/,
    );
  });

  it("refuses every call when the shared secret is not configured", () => {
    expect(index).toMatch(/if \(!SECRET\) return json\(500/);
  });

  it("is deployed without JWT verification, because the database sends a shared secret", () => {
    const config = readFileSync(
      new URL("../supabase/config.toml", import.meta.url),
      "utf8",
    );
    expect(config).toMatch(
      /\[functions\.low-stock-push\]\s*\nverify_jwt = false/,
    );
  });
});
