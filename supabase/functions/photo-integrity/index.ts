// Edge Function photo-integrity (issue #20).
// A sweep: hashes the purchase photos that are still pending (oldest upload first) and then
// runs the pending checks. Safe to call any number of times. Nothing client-supplied is
// trusted: the function takes no hash and no time from the caller, it downloads the stored
// object with the service role key and hashes the bytes itself (Web Crypto).
//
// No imports and no dependencies: plain fetch to the Storage and PostgREST URLs.
// Only the service role key may call it. How a deployed project calls it is issue #125.

const BUCKET = "purchase-photos";
const BATCH_SIZE = 20;
const MAX_BYTES = 5242880;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const serviceHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
};

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} failed (HTTP ${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

// Encode each segment, keep the "/" between them.
const objectUrl = (path: string) =>
  `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Downloads the stored object and returns its SHA-256, or throws with the reason.
async function hashObject(path: string): Promise<string> {
  // Storage reports a missing object as HTTP 400 (statusCode "404" in the body), so any
  // non-200 is a failure.
  const res = await fetch(objectUrl(path), { headers: serviceHeaders });
  if (res.status !== 200) {
    const text = await res.text();
    throw new Error(`download failed (HTTP ${res.status}): ${text}`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_BYTES) {
    await res.body?.cancel();
    throw new Error(`body over ${MAX_BYTES} bytes (${declared})`);
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength === 0) throw new Error("empty body");
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`body over ${MAX_BYTES} bytes (${bytes.byteLength})`);
  }
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json(405, { error: "method not allowed" });
  }

  const auth = req.headers.get("authorization");
  if (!auth) return json(401, { error: "missing authorization header" });
  if (!SERVICE_KEY || auth !== `Bearer ${SERVICE_KEY}`) {
    return json(403, { error: "service role only" });
  }

  let paths: string[];
  try {
    paths = await rpc("pending_purchase_photos", { p_limit: BATCH_SIZE });
  } catch (error) {
    return json(500, { error: String(error) });
  }

  let hashed = 0;
  let failed = 0;
  for (const path of paths) {
    try {
      const sha256 = await hashObject(path);
      await rpc("record_purchase_photo_hash", {
        p_path: path,
        p_sha256: sha256,
      });
      hashed++;
    } catch (error) {
      failed++;
      try {
        await rpc("record_purchase_photo_failure", {
          p_path: path,
          p_error: String(error),
        });
      } catch {
        // Nothing more to do for this photo; the loop goes on.
      }
    }
  }

  try {
    const checked = await rpc("check_pending_purchase_photos", {});
    return json(200, { hashed, failed, checked });
  } catch (error) {
    return json(500, { error: String(error) });
  }
});
