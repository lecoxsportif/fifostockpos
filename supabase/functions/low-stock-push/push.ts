// Logic of the Edge Function low-stock-push (issue #61), kept free of Deno globals so the unit
// tests can run it with a fake PostgREST and a fake Expo push service.
//
// The database (migration 20261125000000_low_stock_push.sql) writes the message into push_outbox
// and queues one HTTP call here with only the outbox id. The text is read from the database, never
// from the caller. This code sends it through the Expo Push Service to every device token of an
// active Admin, deletes the tokens Expo reports as invalid, and records the outcome. A failure here
// can never affect a sale: the sale committed before this function was called.

export const DEFAULT_EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Expo accepts at most 100 messages per request. */
export const EXPO_BATCH_SIZE = 100;
/** The Android notification channel the app creates (apps/mobile/src/notifications). */
export const ANDROID_CHANNEL_ID = "low-stock";

export interface OutboxRow {
  id: number;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sent_at: string | null;
}

export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound: "default";
  priority: "high";
  channelId: string;
}

export interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

export interface PushDeps {
  loadOutbox(id: number): Promise<OutboxRow | null>;
  /** The tokens of active Admins only. */
  loadTokens(): Promise<string[]>;
  deleteToken(token: string): Promise<void>;
  markSent(id: number, result: Record<string, unknown>): Promise<void>;
  /** One Expo request (at most EXPO_BATCH_SIZE messages). Rejects on any transport or HTTP failure. */
  send(messages: ExpoMessage[]): Promise<ExpoTicket[]>;
}

export interface PushOutcome {
  status: number;
  body: Record<string, unknown>;
}

export async function handleLowStockPush(
  outboxId: unknown,
  deps: PushDeps,
): Promise<PushOutcome> {
  if (
    typeof outboxId !== "number" ||
    !Number.isSafeInteger(outboxId) ||
    outboxId < 1
  ) {
    return {
      status: 400,
      body: { error: "outbox_id must be a positive integer" },
    };
  }
  const row = await deps.loadOutbox(outboxId);
  if (!row) return { status: 404, body: { error: "unknown outbox_id" } };
  // Idempotent: a repeated call (a retry) never sends the same message twice.
  if (row.sent_at) return { status: 200, body: { skipped: "already sent" } };

  const tokens = [...new Set(await deps.loadTokens())];
  const messages: ExpoMessage[] = tokens.map((to) => ({
    to,
    title: row.title,
    body: row.body,
    data: row.data,
    sound: "default",
    priority: "high",
    channelId: ANDROID_CHANNEL_ID,
  }));

  let sent = 0;
  let removed = 0;
  const errors: string[] = [];
  for (let i = 0; i < messages.length; i += EXPO_BATCH_SIZE) {
    const batch = messages.slice(i, i + EXPO_BATCH_SIZE);
    let tickets: ExpoTicket[];
    try {
      tickets = await deps.send(batch);
    } catch (e) {
      // The push service is down or rejected the request. Not marked as sent, so a retry is
      // possible; the answer names the cause only (never a token or a key).
      return {
        status: 502,
        body: {
          error: "push service failed",
          cause: e instanceof Error ? e.name : "error",
          sent,
          removed,
        },
      };
    }
    if (!Array.isArray(tickets) || tickets.length !== batch.length) {
      return {
        status: 502,
        body: {
          error: "push service answered with an unexpected shape",
          sent,
          removed,
        },
      };
    }
    for (let k = 0; k < batch.length; k++) {
      const t = tickets[k];
      if (t.status === "ok") {
        sent++;
      } else if (t.details?.error === "DeviceNotRegistered") {
        // The token is dead (app uninstalled, data cleared): delete it.
        await deps.deleteToken(batch[k].to);
        removed++;
      } else {
        errors.push(t.details?.error ?? "error");
      }
    }
  }
  const result = { recipients: tokens.length, sent, removed, errors };
  await deps.markSent(outboxId, result);
  return { status: 200, body: result };
}

export type PushFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** The real dependencies: PostgREST with the service role key, and the Expo Push Service. */
export function createDeps(opts: {
  fetch: PushFetch;
  supabaseUrl: string;
  serviceKey: string;
  expoUrl?: string;
  expoAccessToken?: string;
}): PushDeps {
  const rest = `${opts.supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
  const db = {
    apikey: opts.serviceKey,
    Authorization: `Bearer ${opts.serviceKey}`,
  };

  async function call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const res = await opts.fetch(`${rest}/${path}`, {
      method,
      headers: { ...db, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok)
      throw new Error(
        `PostgREST ${method} ${path.split("?")[0]} failed (HTTP ${res.status})`,
      );
    return text ? JSON.parse(text) : null;
  }

  return {
    async loadOutbox(id) {
      const rows = (await call(
        "GET",
        `push_outbox?id=eq.${id}&select=id,title,body,data,sent_at`,
      )) as OutboxRow[];
      return rows[0] ?? null;
    },
    async loadTokens() {
      const rows = (await call(
        "GET",
        "device_tokens?select=token,profiles!inner(role,active)&profiles.role=eq.admin&profiles.active=eq.true",
      )) as { token: string }[];
      return rows.map((r) => r.token);
    },
    async deleteToken(token) {
      await call(
        "DELETE",
        `device_tokens?token=eq.${encodeURIComponent(token)}`,
      );
    },
    async markSent(id, result) {
      await call("PATCH", `push_outbox?id=eq.${id}`, {
        sent_at: new Date().toISOString(),
        result,
      });
    },
    async send(messages) {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": "application/json",
      };
      if (opts.expoAccessToken)
        headers.Authorization = `Bearer ${opts.expoAccessToken}`;
      const res = await opts.fetch(opts.expoUrl ?? DEFAULT_EXPO_PUSH_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(messages),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`Expo push failed (HTTP ${res.status})`);
      const parsed = JSON.parse(text) as { data?: ExpoTicket[] };
      return parsed.data ?? [];
    },
  };
}
