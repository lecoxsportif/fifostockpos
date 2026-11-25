// Edge Function low-stock-push (issue #61).
// Called by the database (pg_net, after the transaction that made an item low on stock has
// committed) with { "outbox_id": <number> }. Sends that push_outbox message to the phones of
// active Admins through the Expo Push Service. The logic is in push.ts.
//
// Secrets (Edge Function secrets, never in the repository or the app):
//   LOW_STOCK_PUSH_SECRET  shared secret; the database sends it as a Bearer token (it is the same
//                          value as the Vault secret low_stock_push_secret). Without it the
//                          function refuses every call.
//   EXPO_ACCESS_TOKEN      optional, Expo "enhanced push security" access token.
//   EXPO_PUSH_URL          optional override of the Expo endpoint (tests only).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
//
// This function is called with a shared secret, not a user JWT, so it is deployed without JWT
// verification (supabase/config.toml has verify_jwt = false for it).

import { createDeps, handleLowStockPush } from "./push.ts";

const SECRET = Deno.env.get("LOW_STOCK_PUSH_SECRET") ?? "";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Compares without leaking the position of the first difference.
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (!SECRET) return json(500, { error: "LOW_STOCK_PUSH_SECRET is not set" });
  const bearer = (req.headers.get("authorization") ?? "").replace(
    /^Bearer\s+/i,
    "",
  );
  if (!sameSecret(bearer, SECRET)) return json(401, { error: "unauthorized" });

  let body: { outbox_id?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "body must be JSON" });
  }

  const deps = createDeps({
    fetch: (url, init) => fetch(url, init),
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    expoUrl: Deno.env.get("EXPO_PUSH_URL") || undefined,
    expoAccessToken: Deno.env.get("EXPO_ACCESS_TOKEN") || undefined,
  });
  try {
    const out = await handleLowStockPush(body.outbox_id, deps);
    return json(out.status, out.body);
  } catch (e) {
    console.error(
      "low-stock-push failed:",
      e instanceof Error ? e.message : "error",
    );
    return json(500, { error: "failed" });
  }
});
