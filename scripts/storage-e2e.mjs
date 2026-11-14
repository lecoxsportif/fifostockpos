// HTTP tests for the purchase-photos Storage bucket (#19), against the local Supabase stack.
// Node built-ins only. Run with `pnpm test:storage` after `supabase start` and `supabase db reset`.
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script creates its own users and objects and removes them at the
// end, so it can run twice in a row.
//
// Storage reports every error as HTTP 400 with the real code in the JSON body (`statusCode`,
// a string), so the tests assert the body value. The path ".." cannot be sent over HTTP (the URL
// is normalised before it leaves the client); the pgTAP test covers it.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

const BUCKET = "purchase-photos";
const OTHER_BUCKET = `e2e-other-${randomUUID().slice(0, 8)}`;
const MAX_BYTES = 5242880;
const PASSWORD = "e2e-password-123456";
const RLS_MESSAGE = "new row violates row-level security policy";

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
const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const anon = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };
const JSON_TYPE = { "content-type": "application/json" };

async function call(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${API_URL}${path}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return {
    status: res.status,
    text,
    json,
    code: json?.statusCode,
    message: json?.message,
  };
}

const post = (path, headers, payload) =>
  call(path, {
    method: "POST",
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });

const created = []; // object paths to remove at the end
const users = [];

// Encode each segment, but keep "/" and keep an empty last segment ("<id>/").
const objectUrl = (path, kind = "object", bucket = BUCKET) =>
  `/storage/v1/${kind}/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`;

function upload(
  user,
  path,
  {
    type = "image/jpeg",
    body = Buffer.from("photo"),
    upsert = false,
    bucket = BUCKET,
  } = {},
) {
  created.push(path);
  const headers = { ...user.headers, "content-type": type };
  if (upsert) headers["x-upsert"] = "true";
  return call(objectUrl(path, "object", bucket), {
    method: "POST",
    headers,
    body,
  });
}

const list = (user, prefix) =>
  post(`/storage/v1/object/list/${BUCKET}`, user.headers, { prefix });
const sign = (user, path, expiresIn = 300) =>
  post(objectUrl(path, "object/sign"), user.headers, { expiresIn });
const download = (user, path) =>
  call(objectUrl(path, "object/authenticated"), { headers: user.headers });
const serviceHas = async (path) =>
  (
    await fetch(`${API_URL}${objectUrl(path, "object/authenticated")}`, {
      headers: service,
    })
  ).status === 200;
const serviceBytes = async (path) => {
  const res = await fetch(
    `${API_URL}${objectUrl(path, "object/authenticated")}`,
    {
      headers: service,
    },
  );
  assert.equal(res.status, 200, `service key can read ${path}`);
  return Buffer.from(await res.arrayBuffer());
};

function assertRls(res, what) {
  assert.equal(
    res.code,
    "403",
    `${what}: body statusCode (HTTP ${res.status}, ${res.text})`,
  );
  assert.equal(res.message, RLS_MESSAGE, `${what}: message`);
}
function assertNotFound(res, what) {
  assert.notEqual(res.status, 200, what);
  assert.equal(res.code, "404", `${what}: ${res.text}`);
  assert.match(res.message, /not found/i, what);
}

async function setActive(user, active) {
  const res = await call(`/rest/v1/profiles?id=eq.${user.id}`, {
    method: "PATCH",
    headers: { ...service, ...JSON_TYPE },
    body: JSON.stringify({ active }),
  });
  assert.equal(res.status, 204, res.text);
}

async function makeUser(label, role) {
  const email = `e2e-${label}-${randomUUID()}@example.com`;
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

const jwtPayload = (token) =>
  JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let admin,
  buyer,
  buyer2,
  cashier,
  noRole,
  inactiveBuyer,
  inactiveAdmin,
  sharedPath;

before(async () => {
  const bucket = await post("/storage/v1/bucket", service, {
    id: OTHER_BUCKET,
    name: OTHER_BUCKET,
    public: false,
  });
  assert.equal(bucket.status, 200, bucket.text);
  admin = await makeUser("admin", "admin");
  buyer = await makeUser("buyer", "buyer");
  buyer2 = await makeUser("buyer2", "buyer");
  cashier = await makeUser("cashier", "cashier");
  noRole = await makeUser("norole", null);
  inactiveBuyer = await makeUser("inactive-buyer", "buyer");
  inactiveAdmin = await makeUser("inactive-admin", "admin");
  // Deactivated after sign-in: the old JWT is still valid, the profile is not.
  await setActive(inactiveBuyer, false);
  await setActive(inactiveAdmin, false);
  sharedPath = `${buyer.id}/shared.jpg`;
  assert.equal((await upload(buyer, sharedPath)).status, 200);
});

after(async () => {
  const paths = [...new Set(created)].filter((p) => !p.endsWith("/"));
  for (let i = 0; i < paths.length; i += 100) {
    await call(`/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
    });
  }
  await call(`/storage/v1/bucket/${OTHER_BUCKET}`, {
    method: "DELETE",
    headers: service,
  });
  for (const user of users) {
    await call(`/auth/v1/admin/users/${user.id}`, {
      method: "DELETE",
      headers: service,
    });
  }
});

describe("buyer upload (B)", () => {
  for (const [ext, type] of [
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
  ]) {
    test(`uploads <own id>/<uuid>.${ext} as ${type}`, async () => {
      const res = await upload(buyer, `${buyer.id}/${randomUUID()}.${ext}`, {
        type,
      });
      assert.equal(res.status, 200, res.text);
    });
  }

  test("a 100-character file name is accepted", async () => {
    const res = await upload(buyer, `${buyer.id}/${"a".repeat(100)}.jpg`);
    assert.equal(res.status, 200, res.text);
  });

  test("a text file sent as image/jpeg is accepted (only the declared type is checked)", async () => {
    const res = await upload(buyer, `${buyer.id}/not-a-photo.jpg`, {
      body: Buffer.from("plain text, not a jpeg"),
    });
    assert.equal(res.status, 200, res.text);
  });

  test("bad paths are rejected by RLS and store nothing", async () => {
    const rejected = [
      ["another buyer id as folder", `${buyer2.id}/a.jpg`],
      ["no folder", "a.jpg"],
      ["uppercase own id", `${buyer.id.toUpperCase()}/a.jpg`],
      ["extra folder", `${buyer.id}/x/a.jpg`],
      ["empty file name", `${buyer.id}/`],
      ["a.gif", `${buyer.id}/a.gif`],
      ["no extension", `${buyer.id}/a`],
      ["uppercase extension", `${buyer.id}/a.JPG`],
      ["space in the name", `${buyer.id}/a b.jpg`],
      ["extra dot", `${buyer.id}/a.b.jpg`],
      ["double dot", `${buyer.id}/a..jpg`],
      ["101-character name", `${buyer.id}/${"a".repeat(101)}.jpg`],
    ];
    for (const [what, path] of rejected) {
      assertRls(await upload(buyer, path), what);
      if (!path.endsWith("/"))
        assert.equal(await serviceHas(path), false, `${what}: stored`);
    }
  });

  test("an upload to another bucket id is rejected by RLS", async () => {
    const res = await upload(buyer, `${buyer.id}/a.jpg`, {
      bucket: OTHER_BUCKET,
    });
    assertRls(res, "other bucket");
  });

  test("an upload to a bucket that does not exist reports Bucket not found", async () => {
    const res = await upload(buyer, `${buyer.id}/a.jpg`, {
      bucket: "no-such-bucket",
    });
    assert.equal(res.code, "404", res.text);
  });

  test("size: 5242880 bytes is accepted, 5242881 is 413", async () => {
    const ok = await upload(buyer, `${buyer.id}/max.jpg`, {
      body: Buffer.alloc(MAX_BYTES),
    });
    assert.equal(ok.status, 200, ok.text);
    const big = await upload(buyer, `${buyer.id}/too-big.jpg`, {
      body: Buffer.alloc(MAX_BYTES + 1),
    });
    assert.equal(big.code, "413", big.text);
    assert.equal(big.json.error, "Payload too large");
    assert.equal(big.message, "The object exceeded the maximum allowed size");
    assert.equal(await serviceHas(`${buyer.id}/too-big.jpg`), false);
  });

  test("type: gif and text/plain are 415", async () => {
    for (const type of ["image/gif", "text/plain"]) {
      const res = await upload(buyer, `${buyer.id}/type-${randomUUID()}.jpg`, {
        type,
      });
      assert.equal(res.code, "415", res.text);
      assert.equal(res.json.error, "invalid_mime_type");
    }
  });

  test("a second upload to an existing path is 409 and the file is unchanged", async () => {
    const path = `${buyer.id}/dup.jpg`;
    const first = Buffer.from("first version");
    assert.equal((await upload(buyer, path, { body: first })).status, 200);
    const again = await upload(buyer, path, {
      body: Buffer.from("second version"),
    });
    assert.equal(again.code, "409", again.text);
    assert.equal(again.json.error, "Duplicate");
    assert.equal(again.message, "The resource already exists");
    assert.deepEqual(await serviceBytes(path), first);
  });

  test("x-upsert on an existing path is denied by RLS and the file is unchanged", async () => {
    const path = `${buyer.id}/upsert.jpg`;
    const first = Buffer.from("original");
    assert.equal((await upload(buyer, path, { body: first })).status, 200);
    const res = await upload(buyer, path, {
      body: Buffer.from("overwritten"),
      upsert: true,
    });
    assertRls(res, "buyer upsert");
    assert.deepEqual(await serviceBytes(path), first);
  });
});

describe("buyer cannot delete, move, copy, list or download (C)", () => {
  const body = Buffer.from("keep me");
  let path;
  before(async () => {
    path = `${buyer.id}/keep.jpg`;
    assert.equal((await upload(buyer, path, { body })).status, 200);
  });

  test("delete leaves the file in place", async () => {
    const single = await call(objectUrl(path), {
      method: "DELETE",
      headers: buyer.headers,
    });
    assert.notEqual(single.status, 200, single.text);
    const many = await call(`/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...buyer.headers, ...JSON_TYPE },
      body: JSON.stringify({ prefixes: [path] }),
    });
    if (many.status === 200) assert.deepEqual(many.json, []);
    assert.deepEqual(await serviceBytes(path), body);
    assert.equal(
      (await download(admin, path)).status,
      200,
      "admin still reads it",
    );
  });

  test("move and copy fail and create nothing", async () => {
    for (const op of ["move", "copy"]) {
      const destinationKey = `${buyer.id}/${op}d.jpg`;
      created.push(destinationKey);
      const res = await post(`/storage/v1/object/${op}`, buyer.headers, {
        bucketId: BUCKET,
        sourceKey: path,
        destinationKey,
      });
      assert.notEqual(res.status, 200, res.text);
      assert.equal(
        await serviceHas(destinationKey),
        false,
        `${op} created an object`,
      );
    }
    assert.deepEqual(await serviceBytes(path), body);
  });

  test("list is empty, download and sign are Object not found, own and other folders", async () => {
    const theirs = `${buyer2.id}/theirs.jpg`;
    assert.equal((await upload(buyer2, theirs)).status, 200);
    for (const [prefix, file] of [
      [buyer.id, path],
      [buyer2.id, theirs],
    ]) {
      const res = await list(buyer, prefix);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.json, []);
      assertNotFound(await download(buyer, file), "buyer download");
      assertNotFound(await sign(buyer, file), "buyer sign");
    }
  });
});

describe("admin read (D)", () => {
  const body = Buffer.from("admin can read me");
  let path;
  before(async () => {
    path = `${buyer.id}/readable.jpg`;
    assert.equal((await upload(buyer, path, { body })).status, 200);
  });

  test("a 300 second signed URL returns the exact bytes with no Authorization header", async () => {
    const res = await sign(admin, path, 300);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.signedURL);
    const token = new URL(`http://x${res.json.signedURL}`).searchParams.get(
      "token",
    );
    const claims = jwtPayload(token);
    assert.equal(claims.exp - claims.iat, 300);
    const file = await fetch(`${API_URL}/storage/v1${res.json.signedURL}`);
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), body);
  });

  test("an expired signed URL is refused", async () => {
    const res = await sign(admin, path, 1);
    assert.equal(res.status, 200, res.text);
    await sleep(2500);
    const file = await call(`/storage/v1${res.json.signedURL}`);
    assert.notEqual(file.status, 200);
    assert.equal(file.code, "400", file.text);
    assert.equal(file.json.error, "InvalidJWT");
  });

  test("signing a path that does not exist is Object not found", async () => {
    assertNotFound(
      await sign(admin, `${buyer.id}/missing.jpg`),
      "sign missing",
    );
  });

  test("list returns the buyer files and download returns 200", async () => {
    const res = await list(admin, buyer.id);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.some((o) => o.name === "readable.jpg"));
    const file = await fetch(
      `${API_URL}${objectUrl(path, "object/authenticated")}`,
      {
        headers: admin.headers,
      },
    );
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), body);
  });

  test("admin cannot upload, overwrite or delete", async () => {
    assertRls(await upload(admin, `${admin.id}/a.jpg`), "admin upload");
    assertRls(
      await upload(admin, `${buyer.id}/by-admin.jpg`),
      "admin upload to a buyer folder",
    );
    const over = await upload(admin, path, {
      body: Buffer.from("overwritten"),
      upsert: true,
    });
    assertRls(over, "admin upsert");
    const del = await call(objectUrl(path), {
      method: "DELETE",
      headers: admin.headers,
    });
    assert.notEqual(del.status, 200, del.text);
    await call(`/storage/v1/object/${BUCKET}`, {
      method: "DELETE",
      headers: { ...admin.headers, ...JSON_TYPE },
      body: JSON.stringify({ prefixes: [path] }),
    });
    assert.deepEqual(await serviceBytes(path), body);
  });
});

describe("everyone else is denied (E)", () => {
  test("upload, list, download and sign are all denied", async () => {
    const others = [
      ["cashier", cashier],
      ["user with no role", noRole],
      ["inactive buyer", inactiveBuyer],
      ["inactive admin", inactiveAdmin],
    ];
    for (const [label, user] of others) {
      assertRls(await upload(user, `${user.id}/a.jpg`), `${label} upload`);
      const res = await list(user, buyer.id);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.json, [], `${label} list`);
      assertNotFound(await download(user, sharedPath), `${label} download`);
      assertNotFound(await sign(user, sharedPath), `${label} sign`);
    }
    assert.equal(
      (await download(admin, sharedPath)).status,
      200,
      "an active admin reads it",
    );
  });

  test("deactivating a user takes effect on the next request with the old token", async () => {
    const user = await makeUser("deactivated-buyer", "buyer");
    assert.equal((await upload(user, `${user.id}/before.jpg`)).status, 200);
    await setActive(user, false);
    assertRls(
      await upload(user, `${user.id}/after.jpg`),
      "deactivated buyer upload",
    );

    const reader = await makeUser("deactivated-admin", "admin");
    assert.equal((await sign(reader, sharedPath)).status, 200);
    await setActive(reader, false);
    assertNotFound(await sign(reader, sharedPath), "deactivated admin sign");
    assertNotFound(
      await download(reader, sharedPath),
      "deactivated admin download",
    );
  });

  test("anonymous callers get nothing", async () => {
    for (const [label, headers] of [
      ["anon key", anon],
      ["no key", {}],
    ]) {
      const up = await upload({ headers }, `${buyer.id}/anon.jpg`);
      assert.ok(
        up.status !== 200 && ["401", "403"].includes(up.code),
        `${label} upload: ${up.text}`,
      );
      const ls = await list({ headers }, buyer.id);
      assert.ok(
        ls.status !== 200 || ls.json.length === 0,
        `${label} list: ${ls.text}`,
      );
      const dl = await download({ headers }, sharedPath);
      assert.ok(dl.status >= 400, `${label} download: ${dl.text}`);
      const sg = await sign({ headers }, sharedPath);
      assert.ok(
        sg.status >= 400 && !sg.json?.signedURL,
        `${label} sign: ${sg.text}`,
      );
    }
  });

  test("the public URL does not serve the file", async () => {
    const res = await call(objectUrl(sharedPath, "object/public"));
    assert.notEqual(res.status, 200);
    assert.equal(res.message, "Bucket not found");
  });
});
