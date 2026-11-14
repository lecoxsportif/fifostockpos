// HTTP tests for the photo-integrity Edge Function (#20), against the local Supabase stack.
// Node built-ins only. Run with `pnpm test:photos` after `supabase start`, `supabase db reset`
// and, in its own terminal, `supabase functions serve` (left running).
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script creates its own users, items, photos and submissions and
// removes what it can at the end, so it can run twice in a row. purchase_photos rows are
// append-only and stay; the script drives its own failing rows to the 10-attempt cap so they do
// not count as failures in the next run. Before the tests it sweeps the pending photos that
// other runs left behind (for example the objects `pnpm test:storage` deleted), for the same
// reason.
//
// Storage reports every error as HTTP 400 with the real code in the JSON body.
import { execSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

const BUCKET = "purchase-photos";
const PASSWORD = "e2e-password-123456";
const HOUR = 3600 * 1000;

function loadEnv() {
  const wanted = ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY"];
  const env = {};
  for (const key of wanted) env[key] = process.env[key];
  if (wanted.every((key) => env[key])) return env;
  const run = (cmd) =>
    execSync(cmd, { encoding: "utf8", shell: true, stdio: "pipe" });
  let out;
  try {
    out = run("supabase status -o env");
  } catch {
    // The CLI is not on the PATH: use the one from npx.
    out = run("npx supabase status -o env");
  }
  for (const line of out.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_0-9]+)="?(.*?)"?$/);
    if (match && wanted.includes(match[1])) env[match[1]] ??= match[2];
  }
  for (const key of wanted)
    assert.ok(env[key], `${key} is not set and not in supabase status`);
  return env;
}

const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
const FN_URL = `${API_URL}/functions/v1/photo-integrity`;
const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const anon = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };
const JSON_TYPE = { "content-type": "application/json" };

// The function server must be running: `supabase functions serve`.
try {
  const res = await fetch(FN_URL, { method: "POST" });
  if (res.status === 404 || res.status >= 500)
    throw new Error(`HTTP ${res.status}`);
} catch {
  console.error(
    `${FN_URL} does not answer. Start the function server in its own terminal with ` +
      "`supabase functions serve` and run this script again.",
  );
  process.exit(1);
}

async function call(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${API_URL}${path}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json, code: json?.statusCode };
}

const post = (path, headers, payload) =>
  call(path, {
    method: "POST",
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });

const objectUrl = (path) =>
  `/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;

const users = [];
const submissionIds = [];
const objectPaths = [];
const failingPaths = [];
let itemId;

async function makeUser(label, role) {
  const email = `e2e-photos-${label}-${randomUUID()}@example.com`;
  const made = await post("/auth/v1/admin/users", service, {
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  assert.equal(made.status, 200, made.text);
  const user = { id: made.json.id, email, headers: {} };
  users.push(user);
  if (role) {
    const res = await call(`/rest/v1/profiles?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify({ role }),
    });
    assert.equal(res.status, 204, res.text);
  }
  const token = await post(
    "/auth/v1/token?grant_type=password",
    { apikey: ANON_KEY },
    { email, password: PASSWORD },
  );
  assert.equal(token.status, 200, token.text);
  user.headers = {
    apikey: ANON_KEY,
    Authorization: `Bearer ${token.json.access_token}`,
  };
  return user;
}

// Uploads as the buyer to <uid>/<uuid>.jpg and returns the path.
async function upload(user, bytes) {
  const path = `${user.id}/${randomUUID()}.jpg`;
  objectPaths.push(path);
  const res = await call(objectUrl(path), {
    method: "POST",
    headers: { ...user.headers, "content-type": "image/jpeg" },
    body: bytes,
  });
  assert.equal(res.status, 200, res.text);
  return path;
}

// Inserts a submission through PostgREST as the buyer; returns its id.
async function submit(
  user,
  path,
  { capturedAt = new Date(), mode = "makola" } = {},
) {
  const id = randomUUID();
  submissionIds.push(id);
  const res = await call("/rest/v1/purchase_submissions", {
    method: "POST",
    headers: { ...user.headers, ...JSON_TYPE, Prefer: "return=minimal" },
    body: JSON.stringify({
      id,
      mode,
      item_id: itemId,
      quantity: 10,
      unit_cost: 100,
      total_paid: mode === "makola" ? 1000 : null,
      photo_path: path,
      buyer_id: user.id,
      captured_at: capturedAt.toISOString(),
    }),
  });
  assert.equal(res.status, 201, res.text);
  return id;
}

const rest = async (query) => {
  const res = await call(`/rest/v1/${query}`, { headers: service });
  assert.equal(res.status, 200, res.text);
  return res.json;
};
const photoRow = async (path) =>
  (
    await rest(`purchase_photos?path=eq.${encodeURIComponent(path)}&select=*`)
  )[0];
const submissionRow = async (id) =>
  (await rest(`purchase_submissions?id=eq.${id}&select=*`))[0];
const flagsOf = (id) =>
  rest(`flags?type=eq.photo_suspect&reference_id=eq.${id}&select=*`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// One call of the function with the service key.
async function sweep(headers = service) {
  const res = await call("/functions/v1/photo-integrity", {
    method: "POST",
    headers,
  });
  return res;
}
async function sweepOk() {
  const res = await sweep();
  assert.equal(res.status, 200, res.text);
  return res.json;
}
// Calls until nothing is hashed or failed any more.
async function sweepUntilQuiet() {
  for (let i = 0; i < 200; i++) {
    const out = await sweepOk();
    if (out.hashed === 0 && out.failed === 0) return;
  }
  assert.fail("the function never went quiet");
}

before(async () => {
  // Leftovers of other runs, for example photos that `pnpm test:storage` uploaded and removed.
  await sweepUntilQuiet();
  const admin = await makeUser("admin", "admin");
  itemId = randomUUID();
  const item = await post(
    "/rest/v1/items",
    { ...service, Prefer: "return=representation" },
    {
      id: itemId,
      name: `e2e photos ${randomUUID()}`,
      unit: "1 pc",
      created_by: admin.id,
    },
  );
  assert.equal(item.status, 201, item.text);
});

after(async () => {
  // Keep this run's failing rows from counting as failures in the next run.
  for (const path of failingPaths) {
    const row = await photoRow(path);
    for (let i = row?.hash_attempts ?? 10; i < 10; i++) {
      await post("/rest/v1/rpc/record_purchase_photo_failure", service, {
        p_path: path,
        p_error: "e2e cleanup",
      });
    }
  }
  const ids = submissionIds;
  for (let i = 0; i < ids.length; i += 50) {
    await call(
      `/rest/v1/purchase_submissions?id=in.(${ids.slice(i, i + 50).join(",")})`,
      { method: "DELETE", headers: service },
    );
  }
  const paths = [...new Set(objectPaths)];
  for (let i = 0; i < paths.length; i += 100) {
    await call(`/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
    });
  }
  if (itemId) {
    await call(`/rest/v1/items?id=eq.${itemId}`, {
      method: "DELETE",
      headers: service,
    });
  }
  for (const user of users) {
    await call(`/auth/v1/admin/users/${user.id}`, {
      method: "DELETE",
      headers: service,
    });
  }
});

describe("who may call the function", () => {
  test("a Buyer token, the anon key and no header are rejected and a pending photo stays pending", async () => {
    const buyer = await makeUser("auth-buyer", "buyer");
    const path = await upload(buyer, randomBytes(200));
    const before = await photoRow(path);
    assert.equal(before.sha256, null);

    const asBuyer = await sweep(buyer.headers);
    assert.equal(asBuyer.status, 403, asBuyer.text);
    assert.deepEqual(asBuyer.json, { error: "service role only" });
    const asAnon = await sweep(anon);
    assert.equal(asAnon.status, 403, asAnon.text);
    assert.deepEqual(asAnon.json, { error: "service role only" });
    const noHeader = await sweep({});
    assert.equal(noHeader.status, 401, noHeader.text);

    const after = await photoRow(path);
    assert.equal(after.sha256, null, "the photo is still pending");
    assert.equal(after.hash_attempts, 0);
  });

  test("a GET is 405", async () => {
    const res = await call("/functions/v1/photo-integrity", {
      method: "GET",
      headers: service,
    });
    assert.equal(res.status, 405, res.text);
  });
});

describe("hashing and the duplicate rule", () => {
  test("the same bytes under two paths by two buyers: the second submission gets one duplicate flag", async () => {
    const buyer1 = await makeUser("dup-1", "buyer");
    const buyer2 = await makeUser("dup-2", "buyer");
    const bytes = randomBytes(4096);
    const path1 = await upload(buyer1, bytes);
    const first = await submit(buyer1, path1);
    const path2 = await upload(buyer2, bytes);
    const second = await submit(buyer2, path2);
    await sweepUntilQuiet();

    assert.equal((await flagsOf(first)).length, 0, "the first is not flagged");
    const flags = await flagsOf(second);
    assert.equal(flags.length, 1);
    assert.equal(flags[0].status, "open");
    assert.deepEqual(flags[0].details.reasons, ["duplicate_hash"]);
    assert.equal(flags[0].details.earlier_submission_id, first);
    assert.equal(flags[0].details.earlier_photo_path, path1);
    assert.equal(flags[0].details.sha256, sha256(bytes));
  });

  test("the stored hash equals the SHA-256 of the exact uploaded bytes, and different bytes give no flag", async () => {
    const buyer = await makeUser("hash", "buyer");
    const bytesA = randomBytes(1500);
    const bytesB = randomBytes(1500);
    const pathA = await upload(buyer, bytesA);
    const pathB = await upload(buyer, bytesB);
    const a = await submit(buyer, pathA);
    const b = await submit(buyer, pathB);
    await sweepUntilQuiet();

    assert.equal((await photoRow(pathA)).sha256, sha256(bytesA));
    assert.equal((await photoRow(pathB)).sha256, sha256(bytesB));
    assert.notEqual(sha256(bytesA), sha256(bytesB));
    assert.equal((await flagsOf(a)).length, 0);
    assert.equal((await flagsOf(b)).length, 0);
  });
});

describe("the time gap rule", () => {
  test("25 hours before now is flagged, 1 hour before is not", async () => {
    const buyer = await makeUser("gap", "buyer");
    const oldPath = await upload(buyer, randomBytes(300));
    const old = await submit(buyer, oldPath, {
      capturedAt: new Date(Date.now() - 25 * HOUR),
    });
    const freshPath = await upload(buyer, randomBytes(300));
    const fresh = await submit(buyer, freshPath, {
      capturedAt: new Date(Date.now() - HOUR),
    });
    await sweepUntilQuiet();

    const flags = await flagsOf(old);
    assert.equal(flags.length, 1);
    assert.deepEqual(flags[0].details.reasons, ["time_gap"]);
    assert.ok(Math.abs(flags[0].details.gap_seconds - 25 * 3600) < 60);
    assert.equal((await flagsOf(fresh)).length, 0);
  });

  test("a duplicate with an old capture time gets one flag with both reasons", async () => {
    const buyer1 = await makeUser("both-1", "buyer");
    const buyer2 = await makeUser("both-2", "buyer");
    const bytes = randomBytes(700);
    const first = await submit(buyer1, await upload(buyer1, bytes));
    const second = await submit(buyer2, await upload(buyer2, bytes), {
      capturedAt: new Date(Date.now() - 48 * HOUR),
    });
    await sweepUntilQuiet();

    assert.equal((await flagsOf(first)).length, 0);
    const flags = await flagsOf(second);
    assert.equal(flags.length, 1);
    assert.deepEqual(flags[0].details.reasons, ["duplicate_hash", "time_gap"]);
    assert.equal(flags[0].details.earlier_submission_id, first);
  });
});

describe("arrival order, retries and Melchior", () => {
  test("a submission inserted before its upload and one inserted after both end up checked", async () => {
    const buyer = await makeUser("order", "buyer");
    // Submission first: the path does not exist yet.
    const pathBefore = `${buyer.id}/${randomUUID()}.jpg`;
    const before = await submit(buyer, pathBefore);
    assert.equal((await submissionRow(before)).photo_checked_at, null);
    objectPaths.push(pathBefore);
    const up = await call(objectUrl(pathBefore), {
      method: "POST",
      headers: { ...buyer.headers, "content-type": "image/jpeg" },
      body: randomBytes(256),
    });
    assert.equal(up.status, 200, up.text);
    assert.equal((await submissionRow(before)).photo_checked_at, null);
    // Upload first, hashed, then the submission.
    const pathAfter = await upload(buyer, randomBytes(256));
    await sweepUntilQuiet();
    const after = await submit(buyer, pathAfter);

    assert.notEqual((await submissionRow(after)).photo_checked_at, null);
    await sweepUntilQuiet();
    assert.notEqual((await submissionRow(before)).photo_checked_at, null);
  });

  test("a second call changes nothing", async () => {
    const buyer = await makeUser("idem", "buyer");
    const path = await upload(buyer, randomBytes(512));
    const id = await submit(buyer, path, {
      capturedAt: new Date(Date.now() - 30 * HOUR),
    });
    const first = await sweepOk();
    assert.equal(first.hashed, 1);
    assert.equal(first.failed, 0);
    const snapshot = async () =>
      JSON.stringify([
        await photoRow(path),
        await submissionRow(id),
        await flagsOf(id),
      ]);
    const state = await snapshot();
    assert.equal((await flagsOf(id)).length, 1);

    assert.deepEqual(await sweepOk(), { hashed: 0, failed: 0, checked: 0 });
    assert.equal(await snapshot(), state);
  });

  test("a Melchior submission (no photo_path) is not processed", async () => {
    const buyer = await makeUser("melchior", "buyer");
    const id = await submit(buyer, null, {
      mode: "melchior",
      capturedAt: new Date(0),
    });
    const out = await sweepOk();
    assert.equal(out.failed, 0);
    assert.equal((await submissionRow(id)).photo_checked_at, null);
    assert.equal((await flagsOf(id)).length, 0);
  });
});

describe("failures", () => {
  test("a photo deleted before it was hashed counts as failed, every call", async () => {
    const buyer = await makeUser("gone", "buyer");
    const path = await upload(buyer, randomBytes(128));
    failingPaths.push(path);
    const del = await call(objectUrl(path), {
      method: "DELETE",
      headers: service,
    });
    assert.equal(del.status, 200, del.text);

    const first = await sweepOk();
    assert.deepEqual(first, { hashed: 0, failed: 1, checked: 0 });
    let row = await photoRow(path);
    assert.equal(row.hash_attempts, 1);
    assert.equal(row.sha256, null);
    assert.ok(row.last_error && row.last_error.length > 0);

    const second = await sweepOk();
    assert.deepEqual(second, { hashed: 0, failed: 1, checked: 0 });
    row = await photoRow(path);
    assert.equal(row.hash_attempts, 2);
  });
});
