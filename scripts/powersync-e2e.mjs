// PowerSync sync-config and upload-path checks (#22), against the local Supabase stack and the
// local PowerSync Service. Node built-ins only.
// Run with `pnpm test:powersync` after `supabase start`, `supabase db reset`,
// `pnpm powersync:reset` and `pnpm powersync:start`.
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. POWERSYNC_URL defaults to http://127.0.0.1:8080. The script refuses
// to run unless both are local. It reads the seed users and changes only profiles and Rice's
// thresholds, always put back in a finally block; the users it creates are deleted again.
// It adds no rows to the business tables, so it can run twice in a row.
//
// The expected values come from SQL written here, run as postgres through `docker exec`, not
// from powersync/sync-config.yaml. What the stream sent is compared with them exactly.
import { execFileSync, execSync, spawnSync } from "node:child_process";
import {
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

const ROOT = new URL("..", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, ROOT), "utf8");

// ---- toml (just enough: [section] headers and key = value lines) ----
function parseToml(text) {
  const out = { "": {} };
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const head = line.match(/^\[([^\]]+)\]$/);
    if (head) {
      section = head[1];
      out[section] ??= {};
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!kv) continue;
    try {
      out[section][kv[1]] = JSON.parse(kv[2].replace(/\s+#.*$/, ""));
    } catch {
      out[section][kv[1]] = kv[2];
    }
  }
  return out;
}
const config = parseToml(read("supabase/config.toml"));
const API_PORT = String(config.api?.port ?? 54321);
const DB_CONTAINER = `supabase_db_${config[""].project_id}`;

// ---- environment, and the local-only guard (before any request) ----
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

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
function isLocal(value, port) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    LOCAL_HOSTS.includes(url.hostname) && (!port || url.port === String(port))
  );
}

const PS_URL = (process.env.POWERSYNC_URL ?? "http://127.0.0.1:8080").replace(
  /\/$/,
  "",
);
const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
if (!isLocal(API_URL, API_PORT) || !isLocal(PS_URL)) {
  console.error(
    `powersync-e2e refuses to run: API_URL ${API_URL} (port ${API_PORT}) and POWERSYNC_URL ${PS_URL} ` +
      `must both be local (hostname localhost, 127.0.0.1 or [::1])`,
  );
  process.exit(1);
}

const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const anon = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };
const bearer = (token) => ({
  apikey: ANON_KEY,
  Authorization: `Bearer ${token}`,
});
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
    code: json?.error_code ?? json?.code,
    message: json?.message,
  };
}
const post = (path, headers, payload, method = "POST") =>
  call(path, {
    method,
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });
const signIn = (email, password) =>
  post("/auth/v1/token?grant_type=password", anon, { email, password });
const createUser = (email, password) =>
  post("/auth/v1/admin/users", service, {
    email,
    password,
    email_confirm: true,
  });
const deleteUser = (id) =>
  call(`/auth/v1/admin/users/${id}`, { method: "DELETE", headers: service });

// ---- accounts: the README table is the source of the passwords, the seed of the ids ----
const ACCOUNTS = {};
for (const m of read("README.md").matchAll(
  /^\|\s*(Admin|Buyer 2|Buyer|Cashier 2|Cashier|Inactive)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm,
)) {
  ACCOUNTS[m[1].toLowerCase().replace(" ", "")] = {
    email: m[2],
    password: m[3],
  };
}
const SEED = read("supabase/seed.sql");
const SEED_IDS = {};
for (const m of SEED.matchAll(
  /\('(5eed0000-[0-9a-f-]+)'::uuid, '([^']+@fifostockpos\.test)'/g,
))
  SEED_IDS[m[2]] = m[1];
for (const a of Object.values(ACCOUNTS)) {
  a.id = SEED_IDS[a.email];
}
const RICE = "5eed1000-0000-4000-8000-000000000001";

// ---- database access through the Supabase db container ----
const psqlArgs = ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres"];
const query = (sql) =>
  execFileSync(
    "docker",
    [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql],
    {
      encoding: "utf8",
    },
  ).trim();
const lines = (sql) => query(sql).split(/\r?\n/).filter(Boolean);
const idSet = (sql) => new Set(lines(sql));

// ---- the literal classification of every public table (a new table forces a decision) ----
const PUBLISHED = [
  "profiles",
  "items",
  "purchase_submissions",
  "sales",
  "sale_lines",
  "refunds",
  "shifts",
  "item_price_state",
];
const NEVER_PUBLISHED = [
  "inventory_batches",
  "sale_line_allocations",
  "sale_line_shortfalls",
  "refund_allocations",
  "flags",
  "purchase_photos",
  "stock_adjustments",
];

// ---- what each role may receive: tables and exact columns ----
const COLUMNS = {
  cashier: {
    items: ["id", "name", "barcode", "unit", "active"],
    item_price_state: ["id", "current_price", "stock_state"],
    shifts: [
      "id",
      "opened_at",
      "opening_float",
      "closed_at",
      "counted_cash",
      "created_at",
    ],
    sales: [
      "id",
      "cashier_id",
      "shift_id",
      "device_time",
      "payment_method",
      "payment_reference",
      "created_at",
    ],
    sale_lines: ["id", "sale_id", "item_id", "quantity", "charged_unit_price"],
    refunds: [
      "id",
      "sale_line_id",
      "quantity",
      "reason",
      "refund_method",
      "cashier_id",
      "device_time",
      "created_at",
    ],
  },
  buyer: {
    items: ["id", "name", "barcode", "unit", "active"],
    purchase_submissions: [
      "id",
      "mode",
      "item_id",
      "quantity",
      "unit_cost",
      "total_paid",
      "photo_path",
      "buyer_id",
      "captured_at",
      "gps_latitude",
      "gps_longitude",
      "status",
      "rejection_reason",
      "created_at",
    ],
  },
};
const FORBIDDEN_CASHIER = [
  "cost_price",
  "selling_price",
  "unit_cost",
  "unit_price_expected",
  "expected_cash",
  "cash_variance",
  "card_total",
  "mobile_money_total",
  "recalculated_at",
  "reorder_threshold",
  "target_stock",
  "created_by",
  "photo_checked_at",
  "details",
];
const FORBIDDEN_BUYER = [
  "current_price",
  "stock_state",
  "selling_price",
  "cost_price",
  "expected_cash",
  "reorder_threshold",
  "target_stock",
];
const FORBIDDEN_TABLES = [
  "flags",
  "inventory_batches",
  "sale_line_allocations",
];

// The ids each role must receive, from literal SQL run as postgres. The role and the active
// flag are read from the database at the moment of the call, so the same function gives the
// expectation before and after a profile change.
function expectedFor(uid) {
  const [role, active] = query(
    `select coalesce(role::text, ''), active from public.profiles where id = '${uid}'`,
  ).split("|");
  if (role === "cashier" && active === "t") {
    return {
      role,
      tables: {
        items: idSet("select id from public.items where active"),
        item_price_state: idSet(
          "select s.item_id from public.item_price_state s join public.items i on i.id = s.item_id where i.active",
        ),
        shifts: idSet(
          `select id from public.shifts where cashier_id = '${uid}'`,
        ),
        sales: idSet(`select id from public.sales where cashier_id = '${uid}'`),
        sale_lines: idSet(
          `select l.id from public.sale_lines l join public.sales s on s.id = l.sale_id where s.cashier_id = '${uid}'`,
        ),
        refunds: idSet(
          `select id from public.refunds where cashier_id = '${uid}'`,
        ),
      },
    };
  }
  if (role === "buyer" && active === "t") {
    return {
      role,
      tables: {
        items: idSet("select id from public.items"),
        purchase_submissions: idSet(
          `select id from public.purchase_submissions where buyer_id = '${uid}'`,
        ),
      },
    };
  }
  return { role: "none", tables: {} };
}

// ---- the sync stream (A7): POST /sync/stream, newline-delimited JSON ----
// Keeps the buckets of the current checkpoint and, on every checkpoint_complete, the rows they
// hold. A removed bucket takes its rows with it.
async function openStream(token) {
  const abort = new AbortController();
  const res = await fetch(`${PS_URL}/sync/stream`, {
    method: "POST",
    headers: { Authorization: `Token ${token}`, ...JSON_TYPE },
    body: JSON.stringify({
      buckets: [],
      raw_data: true,
      client_id: randomUUID(),
    }),
    signal: abort.signal,
  });
  const stream = {
    status: res.status,
    contentType: res.headers.get("content-type"),
    messageKinds: new Set(),
    completes: 0,
    snapshot: {},
    close: () => abort.abort(),
    waiters: [],
  };
  if (!res.ok) {
    stream.text = await res.text();
    return stream;
  }
  const buckets = new Map(); // name -> Map(table/id -> {table, row, rawData})
  let current = new Set();
  const rowOf = (entry) => {
    const rawData = entry.data;
    return {
      table: entry.object_type,
      id: entry.object_id,
      rawData,
      row: typeof rawData === "string" ? JSON.parse(rawData) : rawData,
    };
  };
  const handle = (msg) => {
    const kind = Object.keys(msg)[0];
    stream.messageKinds.add(kind);
    if (kind === "checkpoint") {
      current = new Set(msg.checkpoint.buckets.map((b) => b.bucket));
      for (const name of [...buckets.keys()])
        if (!current.has(name)) buckets.delete(name);
    } else if (kind === "checkpoint_diff") {
      for (const b of msg.checkpoint_diff.updated_buckets ?? [])
        current.add(b.bucket);
      for (const name of msg.checkpoint_diff.removed_buckets ?? []) {
        current.delete(name);
        buckets.delete(name);
      }
    } else if (kind === "data") {
      const { bucket, data } = msg.data;
      const rows = buckets.get(bucket) ?? new Map();
      buckets.set(bucket, rows);
      for (const entry of data) {
        if (entry.op === "CLEAR") rows.clear();
        else if (entry.op === "PUT")
          rows.set(`${entry.object_type}/${entry.object_id}`, rowOf(entry));
        else if (entry.op === "REMOVE")
          rows.delete(`${entry.object_type}/${entry.object_id}`);
      }
    } else if (kind === "checkpoint_complete") {
      const snapshot = {};
      for (const name of current)
        for (const item of buckets.get(name)?.values() ?? []) {
          snapshot[item.table] ??= new Map();
          snapshot[item.table].set(item.id, item);
        }
      stream.snapshot = snapshot;
      stream.completes += 1;
      for (const w of [...stream.waiters]) w();
    }
  };
  (async () => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) handle(JSON.parse(line));
        }
      }
    } catch {
      // aborted by close()
    }
    stream.ended = true;
    for (const w of [...stream.waiters]) w();
  })();
  // Resolves with the snapshot at the first checkpoint_complete after `predicate` holds.
  stream.waitFor = (predicate, ms = 30_000) =>
    new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setTimeout(() => {
        stream.waiters = stream.waiters.filter((w) => w !== check);
        reject(
          new Error(`timed out after ${ms} ms waiting for the stream to match`),
        );
      }, ms);
      const check = () => {
        if (stream.completes > 0 && predicate(stream.snapshot)) {
          clearTimeout(timer);
          stream.waiters = stream.waiters.filter((w) => w !== check);
          resolve({ snapshot: stream.snapshot, ms: Date.now() - started });
        } else if (stream.ended) {
          clearTimeout(timer);
          reject(new Error("the stream ended"));
        }
      };
      stream.waiters.push(check);
      check();
    });
  return stream;
}

// One fresh connection: read to the first checkpoint_complete, then abort.
async function readOnce(token) {
  const stream = await openStream(token);
  if (stream.status !== 200) return stream;
  try {
    await stream.waitFor(() => true, 20_000);
  } finally {
    stream.close();
  }
  return stream;
}

const sizes = (snapshot) =>
  Object.fromEntries(Object.entries(snapshot).map(([t, m]) => [t, m.size]));
const emptySnapshot = (snapshot) =>
  Object.values(snapshot).every((m) => m.size === 0);

// Fresh connections until `predicate(snapshot)` holds, at most `ms`.
async function pollFresh(token, predicate, ms = 30_000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < ms) {
    last = await readOnce(token);
    if (last.status === 200 && predicate(last.snapshot))
      return { ms: Date.now() - started, snapshot: last.snapshot };
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `no match within ${ms} ms; last status ${last?.status}, tables ${JSON.stringify(sizes(last?.snapshot ?? {}))}`,
  );
}

const matches = (expected) => (snapshot) => {
  for (const [table, ids] of Object.entries(expected.tables)) {
    const got = snapshot[table] ?? new Map();
    if (got.size !== ids.size || ![...ids].every((id) => got.has(id)))
      return false;
  }
  return Object.keys(snapshot).every(
    (t) => t in expected.tables || snapshot[t].size === 0,
  );
};

// Exact comparison with a message naming the role, table and column.
function assertSnapshot(who, snapshot, expected, roleKey) {
  const syncedTables = Object.keys(snapshot)
    .filter((t) => snapshot[t].size > 0)
    .sort();
  const expectedTables = Object.keys(expected.tables)
    .filter((t) => expected.tables[t].size > 0)
    .sort();
  assert.deepEqual(syncedTables, expectedTables, `${who}: synced tables`);
  for (const table of Object.keys(expected.tables)) {
    const got = snapshot[table] ?? new Map();
    assert.deepEqual(
      [...got.keys()].sort(),
      [...expected.tables[table]].sort(),
      `${who}: ids in table ${table}`,
    );
    const want = [...COLUMNS[roleKey][table]].sort();
    for (const item of got.values())
      assert.deepEqual(
        Object.keys(item.row).sort(),
        want,
        `${who}: columns of table ${table} (row ${item.id})`,
      );
  }
}

// ---- tokens signed with keys the service may or may not trust ----
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function signJwt(header, payload, privateKey) {
  const input = `${b64(header)}.${b64(payload)}`;
  const signature = createSign("SHA256")
    .update(input)
    .sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${input}.${signature}`;
}
// FAKE local test key: its public half is in powersync/config.yaml (kid powersync-local-test).
// GoTrue cannot be made to issue an expired token or one with another audience, so these are
// signed with this key. It protects nothing: the service it is trusted by is local only.
const TEST_KEY = createPrivateKey({
  format: "jwk",
  key: {
    kty: "EC",
    crv: "P-256",
    x: "7cq7_dDvWaYtfxob_UcITa4KFJxcj11SjdD2XzElCO4",
    y: "keOQDPEtoTQioQUhZlUYi_y1J5FKarPPgfqzUVA_RVQ",
    d: "dwAHCwsS2qhTqAe8-ZlwBipx32xebRxsZARnIwggNUQ",
  },
});

// ---- bookkeeping: what the script may touch, and the proof it put it back ----
const COUNT_TABLES = PUBLISHED.concat(NEVER_PUBLISHED).map(
  (t) => `public.${t}`,
);
const STATE_SQL =
  `select concat_ws('|', ` +
  COUNT_TABLES.map((t) => `(select count(*) from ${t})`).join(", ") +
  `, (select string_agg(id || ':' || coalesce(role::text, '-') || ':' || active || ':' || created_at, ',' order by id) from public.profiles)` +
  `, (select string_agg(id || ':' || reorder_threshold || ':' || target_stock, ',' order by id) from public.items)` +
  `, (select string_agg(item_id || ':' || coalesce(current_price::text, '-') || ':' || stock_state, ',' order by item_id) from public.item_price_state))`;
// A fingerprint of every business row, for "nothing was written".
const ROWS_SQL =
  `select concat_ws('|', ` +
  ["sales", "sale_lines", "refunds", "shifts", "items", "purchase_submissions"]
    .map(
      (t) =>
        `(select md5(coalesce(string_agg(x::text, '#' order by x::text), '')) from public.${t} x)`,
    )
    .join(", ") +
  `, (select md5(coalesce(string_agg(x::text, '#' order by x::text), '')) from public.inventory_batches x)` +
  `, (select count(*) from public.sale_line_allocations), (select count(*) from public.flags))`;

const tokens = {};
const toDelete = [];
const stamp = randomUUID().slice(0, 8);
let stateAtStart;

// created_at of the seed profiles, read once, so a deleted profile comes back identical.
const profileCreated = {};
const restoreSql = (id, role, active) =>
  `insert into public.profiles (id, role, active, created_at) values ('${id}', '${role}', ${active}, '${profileCreated[id]}') on conflict (id) do update set role = excluded.role, active = excluded.active`;
function restoreSeedState() {
  // Profiles back to the seed roles (re-inserting a deleted profile with its created_at) and
  // Rice back to the seed thresholds.
  const roles = {
    admin: ["admin", true],
    buyer: ["buyer", true],
    cashier: ["cashier", true],
    inactive: ["cashier", false],
    cashier2: ["cashier", true],
    buyer2: ["buyer", true],
  };
  for (const [key, [role, active]] of Object.entries(roles))
    query(restoreSql(ACCOUNTS[key].id, role, active));
  query(
    `update public.items set reorder_threshold = 10, target_stock = 40 where id = '${RICE}' and (reorder_threshold, target_stock) is distinct from (10, 40)`,
  );
}

before(async () => {
  assert.deepEqual(
    Object.keys(ACCOUNTS).sort(),
    ["admin", "buyer", "buyer2", "cashier", "cashier2", "inactive"],
    "README table has the six accounts",
  );
  for (const [role, a] of Object.entries(ACCOUNTS)) {
    assert.ok(a.id, `${role}: id found in supabase/seed.sql`);
    const res = await signIn(a.email, a.password);
    assert.equal(res.status, 200, `${role} signs in: ${res.text}`);
    tokens[role] = res.json.access_token;
  }
  for (const a of Object.values(ACCOUNTS))
    profileCreated[a.id] = query(
      `select created_at from public.profiles where id = '${a.id}'`,
    );
  assert.equal(query("show wal_level"), "logical", "A1: wal_level");
  // Start from the seed: a failed earlier run must not leave a changed profile behind.
  restoreSeedState();
  stateAtStart = query(STATE_SQL);
  // A user with a profile whose role is null (made by the sign-up trigger).
  const email = `norole-${stamp}@fifostockpos.test`;
  const created = await createUser(email, "a-long-password-1");
  assert.equal(created.status, 200, created.text);
  toDelete.push(created.json.id);
  ACCOUNTS.norole = { email, id: created.json.id };
  const res = await signIn(email, "a-long-password-1");
  assert.equal(res.status, 200, res.text);
  tokens.norole = res.json.access_token;
});

after(async () => {
  try {
    restoreSeedState();
  } finally {
    while (toDelete.length) await deleteUser(toDelete.pop());
  }
  assert.equal(query(STATE_SQL), stateAtStart, "the seed is unchanged");
});

// ---------------------------------------------------------------------------------------
describe("A. the service runs and validates tokens", () => {
  test("A2: the local GoTrue signs with ES256, so client_auth uses its JWKS", () => {
    const header = JSON.parse(
      Buffer.from(tokens.cashier.split(".")[0], "base64url").toString(),
    );
    assert.equal(header.alg, "ES256");
    assert.match(read("powersync/config.yaml"), /jwks_uri:/);
  });

  test("the seed token is accepted and the response is newline-delimited JSON", async () => {
    const stream = await readOnce(tokens.cashier);
    assert.equal(stream.status, 200);
    assert.match(stream.contentType, /application\/x-ndjson/);
    for (const kind of ["checkpoint", "data", "checkpoint_complete"])
      assert.ok(stream.messageKinds.has(kind), `message kind ${kind}`);
    console.log(
      `  stream: POST ${PS_URL}/sync/stream, ${stream.contentType}, message kinds ${[...stream.messageKinds].join(",")}`,
    );
  });

  test("a token the service must refuse gets 401 and no data", async () => {
    const [h, p, s] = tokens.cashier.split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: "ES256", typ: "JWT", kid: "powersync-local-test" };
    const base = { ...claims, exp: now + 600 };
    const other = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    }).privateKey;
    const cases = {
      "payload changed": `${h}.${b64({ ...claims, sub: ACCOUNTS.cashier2.id })}.${s}`,
      "different key": signJwt(header, base, other),
      expired: signJwt(header, { ...base, exp: now - 60 }, TEST_KEY),
      "wrong aud": signJwt(header, { ...base, aud: "anon" }, TEST_KEY),
    };
    // Control: the same test key with good claims is accepted, so the refusals above are
    // about the claims and not about the test key.
    const control = await readOnce(signJwt(header, base, TEST_KEY));
    assert.equal(control.status, 200, "control token (test key, good claims)");
    for (const [name, token] of Object.entries(cases)) {
      const res = await fetch(`${PS_URL}/sync/stream`, {
        method: "POST",
        headers: { Authorization: `Token ${token}`, ...JSON_TYPE },
        body: JSON.stringify({
          buckets: [],
          raw_data: true,
          client_id: randomUUID(),
        }),
      });
      const text = await res.text();
      assert.equal(res.status, 401, `${name}: status (${text.slice(0, 120)})`);
      assert.ok(
        !text.includes("checkpoint") && !text.includes("5eed"),
        `${name}: no data in the body`,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------
describe("B. what is replicated", () => {
  test("every public table is classified, and the publication is exactly the published list", () => {
    const tables = lines(
      "select tablename from pg_tables where schemaname = 'public'",
    ).sort();
    const known = [...PUBLISHED, ...NEVER_PUBLISHED].sort();
    assert.deepEqual(
      tables.filter((t) => !known.includes(t)),
      [],
      "a public table is in neither the published nor the never-published list",
    );
    assert.deepEqual(
      known.filter((t) => !tables.includes(t)),
      [],
      "a listed table does not exist",
    );
    const pub = lines(
      "select tablename from pg_publication_tables where pubname = 'powersync' and schemaname = 'public'",
    ).sort();
    assert.deepEqual(pub, [...PUBLISHED].sort(), "publication powersync");
    assert.equal(
      query(
        "select puballtables::text || pubinsert::text from pg_publication where pubname = 'powersync'",
      ),
      "falsetrue",
      "not FOR ALL TABLES",
    );
  });

  test("the replication role: attributes and privileges", () => {
    assert.equal(
      query(
        "select rolreplication::text || ',' || rolbypassrls::text || ',' || rolsuper::text || ',' || rolcreatedb::text || ',' || rolcreaterole::text || ',' || rolcanlogin::text from pg_roles where rolname = 'powersync_role'",
      ),
      "true,true,false,false,false,true",
      "powersync_role attributes (replication, bypassrls, super, createdb, createrole, login)",
    );
    const bad = [];
    const rels = lines(
      `select n.nspname || '.' || c.relname || '.' || c.oid
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p', 'v', 'm', 'f')
          -- (extensions: pg_stat_statements views are readable by PUBLIC from the extension itself)
          and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast', 'extensions')`,
    );
    for (const rel of rels) {
      const [schema, name, oid] = rel.split(".");
      const published = schema === "public" && PUBLISHED.includes(name);
      for (const priv of [
        "select",
        "insert",
        "update",
        "delete",
        "truncate",
        "references",
        "trigger",
      ]) {
        const has =
          query(
            `select has_table_privilege('powersync_role', ${oid}, '${priv}')`,
          ) === "t";
        if (has !== (published && priv === "select"))
          bad.push(`${priv} on ${schema}.${name}: ${has}`);
      }
    }
    assert.deepEqual(bad, [], "powersync_role privileges");
  });

  test("setup.sql refuses to run off the local stack and is idempotent", () => {
    const sql = read("powersync/setup.sql");
    assert.match(sql, /app\.settings\.jwt_secret/);
    assert.match(
      sql,
      /super-secret-jwt-token-with-at-least-32-characters-long/,
    );
    assert.match(sql, /refuses to run/);
    // Twice, as postgres.
    for (let i = 0; i < 2; i++)
      execFileSync("docker", [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-q"], {
        input: sql,
        encoding: "utf8",
      });
  });
});

// ---------------------------------------------------------------------------------------
describe("C. what each role receives", () => {
  const WHO = [
    ["cashier", "cashier"],
    ["cashier2", "cashier"],
    ["buyer", "buyer"],
    ["buyer2", "buyer"],
    ["admin", null],
    ["inactive", null],
    ["norole", null],
  ];
  const synced = {};

  before(async () => {
    for (const [name] of WHO) {
      const stream = await readOnce(tokens[name]);
      assert.equal(stream.status, 200, `${name}: token accepted`);
      synced[name] = stream.snapshot;
    }
  });

  for (const [name, roleKey] of WHO) {
    test(`${name}: tables, columns and ids are exactly the expected ones`, () => {
      const expected = expectedFor(ACCOUNTS[name].id);
      if (roleKey) {
        assert.equal(expected.role, roleKey, `${name}: seed role`);
        assertSnapshot(name, synced[name], expected, roleKey);
        assert.ok(
          Object.values(expected.tables).some((s) => s.size > 0),
          `${name}: the seed gives this user data`,
        );
      } else {
        assert.deepEqual(expected.tables, {}, `${name}: expects nothing`);
        assert.ok(emptySnapshot(synced[name]), `${name}: zero rows`);
        assert.deepEqual(sizes(synced[name]), {}, `${name}: zero tables`);
      }
    });
  }

  test("seeded values that make the checks meaningful", () => {
    const c = synced.cashier;
    assert.equal(c.items.size, 3);
    assert.equal(synced.cashier2.sales.size, 3);
    assert.equal(synced.cashier.sales.size, 2);
    assert.equal(synced.buyer.purchase_submissions.size, 3);
    assert.equal(synced.buyer2.purchase_submissions.size, 1);
  });

  test("a Cashier cross-checks against what PostgREST lets the same user read", async () => {
    const readable = {
      items: "items",
      item_price_state: "item_prices",
      shifts: "my_shifts",
      sales: "sales",
      sale_lines: "sale_lines",
      refunds: "refunds",
    };
    await crossCheck("cashier", readable);
    await crossCheck("cashier2", readable);
  });

  test("a Buyer cross-checks against what PostgREST lets the same user read", async () => {
    const readable = {
      items: "items",
      purchase_submissions: "purchase_submissions",
    };
    await crossCheck("buyer", readable);
    await crossCheck("buyer2", readable);
  });

  async function crossCheck(name, readable) {
    const roleKey = ["cashier", "cashier2"].includes(name)
      ? "cashier"
      : "buyer";
    for (const [table, resource] of Object.entries(readable)) {
      const cols = COLUMNS[roleKey][table];
      const select =
        table === "item_price_state"
          ? "id,current_price,stock_state"
          : cols.join(",");
      const res = await call(`/rest/v1/${resource}?select=${select}`, {
        headers: bearer(tokens[name]),
      });
      assert.equal(res.status, 200, `${name}: GET ${resource}: ${res.text}`);
      const visible = new Map(res.json.map((r) => [r.id, r]));
      for (const [id, item] of synced[name][table] ?? []) {
        assert.ok(
          visible.has(id),
          `${name}: table ${table} row ${id} is synced but not readable through RLS (${resource})`,
        );
        if (table === "item_price_state") {
          assert.equal(
            Number(item.row.current_price),
            Number(visible.get(id).current_price),
            `${name}: ${table} ${id} price`,
          );
          assert.equal(item.row.stock_state, visible.get(id).stock_state);
        }
      }
    }
  }

  test("forbidden content never reaches a role", () => {
    for (const name of ["cashier", "cashier2"])
      for (const [table, rows] of Object.entries(synced[name]))
        for (const item of rows.values())
          for (const column of FORBIDDEN_CASHIER)
            assert.ok(
              !(column in item.row),
              `${name} (cashier): column ${column} in table ${table}`,
            );
    for (const name of ["buyer", "buyer2"])
      for (const [table, rows] of Object.entries(synced[name]))
        for (const item of rows.values())
          for (const column of FORBIDDEN_BUYER)
            assert.ok(
              !(column in item.row),
              `${name} (buyer): column ${column} in table ${table}`,
            );
    for (const [name, snapshot] of Object.entries(synced))
      for (const table of Object.keys(snapshot))
        assert.ok(
          !FORBIDDEN_TABLES.includes(table) &&
            !NEVER_PUBLISHED.includes(table) &&
            table !== "profiles",
          `${name}: table ${table} must never be synced`,
        );
  });

  test("the seed gives the hidden columns non-null values, so empty proves hiding", () => {
    assert.notEqual(
      query(
        "select expected_cash || ',' || cash_variance || ',' || card_total || ',' || mobile_money_total || ',' || recalculated_at from public.shifts where id = '5eed4000-0000-4000-8000-000000000002'",
      ),
      "",
    );
    assert.ok(Number(query("select count(*) from public.flags")) > 0, "flags");
    assert.ok(
      Number(query("select count(*) from public.sale_line_allocations")) > 0,
      "allocations",
    );
    assert.ok(
      Number(
        query(
          "select count(*) from public.items where created_by is not null or reorder_threshold > 0",
        ),
      ) > 0,
      "item thresholds",
    );
  });

  test("isolation between users", () => {
    const disjoint = (a, b, tables) => {
      for (const t of tables) {
        const left = new Set(synced[a][t]?.keys() ?? []);
        for (const id of synced[b][t]?.keys() ?? [])
          assert.ok(!left.has(id), `${a} and ${b} both receive ${t} ${id}`);
      }
    };
    disjoint("cashier", "cashier2", [
      "sales",
      "sale_lines",
      "refunds",
      "shifts",
    ]);
    disjoint("buyer", "buyer2", ["purchase_submissions"]);
    const inactiveRows = query(
      "select count(*) from public.sales where cashier_id = '5eed0000-0000-4000-8000-000000000004'",
    );
    assert.equal(inactiveRows, "1", "the inactive cashier owns a sale");
    assert.ok(
      emptySnapshot(synced.inactive),
      "the inactive cashier gets nothing",
    );
  });

  test("numeric columns arrive as JSON strings (A6)", () => {
    const row = synced.cashier.item_price_state.get(RICE);
    const lineRow = [...synced.cashier.sale_lines.values()][0];
    console.log(
      `  numeric: current_price ${JSON.stringify(row.row.current_price)} is ${typeof row.row.current_price}; charged_unit_price is ${typeof lineRow.row.charged_unit_price}; quantity is ${typeof lineRow.row.quantity}`,
    );
    assert.equal(typeof row.row.current_price, "string");
    assert.equal(Number(row.row.current_price), 56000);
    assert.equal(typeof lineRow.row.charged_unit_price, "string");
    assert.equal(
      row.rawData.includes('"current_price":"56000"'),
      true,
      "raw data carries the number as text",
    );
  });
});

// ---------------------------------------------------------------------------------------
describe("static check of powersync/sync-config.yaml", () => {
  const text = read("powersync/sync-config.yaml")
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
  const streamsText = text.slice(text.indexOf("\nstreams:") + 9);
  const streams = [
    ...streamsText.matchAll(/^ {2}([a-z_]+):\s*\n((?: {4}.*\n?)+)/gm),
  ].map((m) => ({ name: m[1], body: m[2] }));

  test("edition 3 and the streams exist", () => {
    assert.match(text, /edition:\s*3/);
    assert.ok(streams.length >= 8, `streams found: ${streams.length}`);
    assert.ok(!text.includes("bucket_definitions"));
  });

  test("no * in any query, every stream auto-subscribes and has a role guard", () => {
    assert.ok(!text.includes("*"), "a * appears in sync-config.yaml");
    for (const s of streams) {
      assert.match(
        s.body,
        /auto_subscribe:\s*true/,
        `${s.name}: auto_subscribe`,
      );
      const role = s.name.startsWith("cashier_")
        ? "cashier"
        : s.name.startsWith("buyer_")
          ? "buyer"
          : undefined;
      assert.ok(role, `${s.name}: a stream is named cashier_* or buyer_*`);
      assert.ok(
        s.body
          .replace(/\s+/g, " ")
          .includes(
            `auth.user_id() IN (SELECT id FROM profiles WHERE role = '${role}' AND active)`,
          ),
        `${s.name}: role guard for ${role}`,
      );
    }
  });

  test("only published tables, and no forbidden column", () => {
    for (const s of streams) {
      const sql = s.body
        .replace(/^\s*query:\s*>-?\s*/m, "")
        .replace(/\s+/g, " ");
      for (const m of sql.matchAll(/\bFROM\s+(\w+)/gi))
        assert.ok(
          PUBLISHED.includes(m[1]),
          `${s.name}: table ${m[1]} is not in the published list`,
        );
      const first = sql.match(/SELECT\s+(.+?)\s+FROM\s+(\w+)/i);
      assert.ok(first, `${s.name}: a SELECT list`);
      const forbidden = s.name.startsWith("cashier_")
        ? FORBIDDEN_CASHIER
        : FORBIDDEN_BUYER;
      const cols = first[1].split(",").map((c) => c.trim());
      const table = first[2];
      const outputs = [];
      for (const c of cols) {
        const [source, alias] = c.split(/\s+AS\s+/i);
        for (const name of [source, alias].filter(Boolean))
          assert.ok(
            !forbidden.includes(name),
            `${s.name}: forbidden column ${name}`,
          );
        outputs.push(alias ?? source);
      }
      const roleKey = s.name.startsWith("cashier_") ? "cashier" : "buyer";
      assert.deepEqual(
        [...outputs].sort(),
        [
          ...COLUMNS[roleKey][
            table === "item_price_state" ? "item_price_state" : table
          ],
        ].sort(),
        `${s.name}: columns of ${table}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------
describe("D. deactivation, role change, profile deletion, price change", () => {
  const cashier2 = () => ACCOUNTS.cashier2.id;
  const setProfile = (set) =>
    query(`update public.profiles set ${set} where id = '${cashier2()}'`);

  test("fresh connection: deactivate, then reactivate", async () => {
    try {
      setProfile("active = false");
      const gone = await pollFresh(tokens.cashier2, emptySnapshot);
      console.log(
        `  deactivated: zero rows after ${gone.ms} ms (fresh connection)`,
      );
      setProfile("active = true");
      const back = await pollFresh(
        tokens.cashier2,
        matches(expectedFor(cashier2())),
      );
      console.log(`  reactivated: rows back after ${back.ms} ms`);
    } finally {
      restoreSeedState();
    }
  });

  test("A4: an open stream loses the data when the profile is deactivated", async () => {
    const stream = await openStream(tokens.cashier2);
    try {
      assert.equal(stream.status, 200);
      await stream.waitFor(matches(expectedFor(cashier2())), 20_000);
      setProfile("active = false");
      const gone = await stream.waitFor(emptySnapshot);
      console.log(`  open stream: data removed after ${gone.ms} ms (A4 holds)`);
      setProfile("active = true");
      const back = await stream.waitFor(matches(expectedFor(cashier2())));
      console.log(`  open stream: data back after ${back.ms} ms`);
    } finally {
      stream.close();
      restoreSeedState();
    }
  });

  test("role change: cashier becomes buyer, then is restored", async () => {
    const stream = await openStream(tokens.cashier2);
    try {
      await stream.waitFor(matches(expectedFor(cashier2())), 20_000);
      const cashierRows = new Set(
        lines(
          `select id from public.sales where cashier_id = '${cashier2()}' union all select id from public.shifts where cashier_id = '${cashier2()}' union all select id from public.refunds where cashier_id = '${cashier2()}' union all select l.id from public.sale_lines l join public.sales s on s.id = l.sale_id where s.cashier_id = '${cashier2()}'`,
        ),
      );
      assert.ok(cashierRows.size > 0);
      const before = query(ROWS_SQL);
      setProfile("role = 'buyer'");
      const expected = expectedFor(cashier2());
      assert.equal(expected.role, "buyer");
      const open = await stream.waitFor(matches(expected));
      const fresh = await pollFresh(tokens.cashier2, matches(expected));
      for (const snapshot of [open.snapshot, fresh.snapshot]) {
        assert.deepEqual(
          Object.keys(snapshot)
            .filter((t) => snapshot[t].size > 0)
            .sort(),
          ["items", "purchase_submissions"].filter(
            (t) => expected.tables[t].size > 0,
          ),
          "buyer tables only",
        );
        for (const rows of Object.values(snapshot))
          for (const id of rows.keys())
            assert.ok(
              !cashierRows.has(id),
              `cashier row ${id} reached the buyer`,
            );
        assertSnapshot("cashier2 as buyer", snapshot, expected, "buyer");
      }
      console.log(
        `  role change: buyer data after ${open.ms} ms (open) / ${fresh.ms} ms (fresh)`,
      );
      assert.equal(
        query(ROWS_SQL),
        before,
        "the rows the cashier created are untouched",
      );
      setProfile("role = 'cashier'");
      await stream.waitFor(matches(expectedFor(cashier2())));
    } finally {
      stream.close();
      restoreSeedState();
    }
  });

  test("profile row deleted: zero rows, then the profile is put back", async () => {
    try {
      query(
        `begin; set local session_replication_role = replica; delete from public.profiles where id = '${cashier2()}'; commit`,
      );
      assert.equal(
        query(
          `select count(*) from public.profiles where id = '${cashier2()}'`,
        ),
        "0",
      );
      const gone = await pollFresh(tokens.cashier2, emptySnapshot);
      console.log(`  profile deleted: zero rows after ${gone.ms} ms`);
    } finally {
      restoreSeedState();
    }
    await pollFresh(tokens.cashier2, matches(expectedFor(cashier2())));
  });

  test("a price and stock change reaches the Cashier, with no cost", async () => {
    const stream = await openStream(tokens.cashier);
    try {
      const got = await stream.waitFor(
        (s) => s.item_price_state?.get(RICE)?.row.stock_state === "ok",
        20_000,
      );
      assert.equal(
        Number(got.snapshot.item_price_state.get(RICE).row.current_price),
        56000,
      );
      query(
        `update public.items set reorder_threshold = 40, target_stock = 40 where id = '${RICE}'`,
      );
      assert.equal(
        query(
          `select stock_state from public.item_price_state where item_id = '${RICE}'`,
        ),
        "low",
        "stock 19 against a threshold of 40",
      );
      const low = await stream.waitFor(
        (s) => s.item_price_state?.get(RICE)?.row.stock_state === "low",
      );
      const row = low.snapshot.item_price_state.get(RICE).row;
      assert.deepEqual(Object.keys(row).sort(), [
        "current_price",
        "id",
        "stock_state",
      ]);
      console.log(`  stock_state low after ${low.ms} ms`);
    } finally {
      restoreSeedState();
      stream.close();
    }
  });
});

// ---------------------------------------------------------------------------------------
describe("E. the upload path goes through Supabase and is held to #16", () => {
  const A = () => ACCOUNTS.cashier.id;
  const B = () => ACCOUNTS.cashier2.id;
  const row = (sql) =>
    JSON.parse(query(`select row_to_json(t) from (${sql}) t`));
  const SALE_A = "5eed5000-0000-4000-8000-000000000005";
  const LINE_A = "5eed6000-0000-4000-8000-000000000006";
  const REFUND_A = "5eed7000-0000-4000-8000-000000000002";
  const SHIFT_A = "5eed4000-0000-4000-8000-000000000001";
  const SUB_BUYER = "5eed2000-0000-4000-8000-000000000001";
  const ITEM_SUGAR = "5eed1000-0000-4000-8000-000000000003";
  const salePayload = (id) =>
    row(
      `select id, cashier_id, shift_id, device_time, payment_method, payment_reference from public.sales where id = '${id}'`,
    );
  const rest = (method, path, token, payload, prefer) =>
    call(`/rest/v1/${path}`, {
      method,
      headers: {
        ...bearer(token),
        ...JSON_TYPE,
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const IGNORE = "resolution=ignore-duplicates,return=minimal";
  const unchanged = async (fn) => {
    const before = query(ROWS_SQL);
    const counts = query(STATE_SQL);
    const result = await fn();
    assert.equal(query(ROWS_SQL), before, "no row changed");
    assert.equal(query(STATE_SQL), counts, "no row added or removed");
    return result;
  };

  test("a Cashier re-sends own sale, line and refund: 201, nothing changes", async () => {
    await unchanged(async () => {
      const sale = await rest(
        "POST",
        "sales?on_conflict=id",
        tokens.cashier,
        salePayload(SALE_A),
        IGNORE,
      );
      assert.equal(sale.status, 201, sale.text);
      const line = await rest(
        "POST",
        "sale_lines?on_conflict=id",
        tokens.cashier,
        row(
          `select id, sale_id, item_id, quantity, charged_unit_price from public.sale_lines where id = '${LINE_A}'`,
        ),
        IGNORE,
      );
      assert.equal(line.status, 201, line.text);
      const refund = await rest(
        "POST",
        "refunds?on_conflict=id",
        tokens.cashier,
        row(
          `select id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time from public.refunds where id = '${REFUND_A}'`,
        ),
        IGNORE,
      );
      assert.equal(refund.status, 201, refund.text);
    });
  });

  test("a Cashier re-sends own shift: conflict target refused, plain insert 409 on shifts_pkey", async () => {
    const shift = row(
      `select id, opened_at, opening_float from public.shifts where id = '${SHIFT_A}'`,
    );
    await unchanged(async () => {
      const upsert = await rest(
        "POST",
        "shifts?on_conflict=id",
        tokens.cashier,
        shift,
        IGNORE,
      );
      assert.equal(upsert.status, 403, upsert.text);
      assert.equal(upsert.code, "42501");
      const plain = await rest(
        "POST",
        "shifts",
        tokens.cashier,
        shift,
        "return=minimal",
      );
      assert.equal(plain.status, 409, plain.text);
      assert.equal(plain.code, "23505");
      assert.match(plain.message, /shifts_pkey/);
      // A second open shift with another id is a different 23505.
      const second = await rest(
        "POST",
        "shifts",
        tokens.cashier,
        { ...shift, id: randomUUID() },
        "return=minimal",
      );
      assert.equal(second.status, 409, second.text);
      assert.equal(second.code, "23505");
      assert.match(second.message, /shifts_one_open_per_cashier/);
      assert.doesNotMatch(second.message, /shifts_pkey/);
      console.log(`  shift re-send message: ${plain.message}`);
      console.log(`  second open shift message: ${second.message}`);
      // Another column, or a representation, is refused.
      const wide = await rest(
        "POST",
        "shifts",
        tokens.cashier,
        { ...shift, id: randomUUID(), counted_cash: 1 },
        "return=minimal",
      );
      assert.equal(wide.status, 403, wide.text);
      assert.equal(wide.code, "42501");
      const repr = await rest(
        "POST",
        "shifts",
        tokens.cashier,
        { ...shift, id: randomUUID() },
        "return=representation",
      );
      assert.equal(repr.status, 403, repr.text);
      assert.equal(repr.code, "42501");
    });
  });

  test("Cashier B cannot write for Cashier A", async () => {
    await unchanged(async () => {
      const sale = await rest(
        "POST",
        "sales?on_conflict=id",
        tokens.cashier2,
        salePayload(SALE_A),
        IGNORE,
      );
      assert.equal(sale.status, 201, sale.text);
      assert.equal(
        query(`select cashier_id from public.sales where id = '${SALE_A}'`),
        A(),
        "A's sale is still A's",
      );
      const seen = await rest(
        "GET",
        `sales?id=eq.${SALE_A}&select=id`,
        tokens.cashier2,
      );
      assert.deepEqual(seen.json, [], "B cannot read A's sale");
      const line = await rest(
        "POST",
        "sale_lines",
        tokens.cashier2,
        {
          id: randomUUID(),
          sale_id: SALE_A,
          item_id: RICE,
          quantity: 1,
          charged_unit_price: 1,
        },
        "return=minimal",
      );
      assert.equal(line.status, 403, line.text);
      assert.equal(line.code, "42501");
    });
    assert.equal(
      query(`select count(*) from public.sales where cashier_id = '${B()}'`),
      "3",
    );
  });

  test("a Buyer re-sends own submission; item inserts are held to the policy", async () => {
    const sub = row(
      `select id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at, gps_latitude, gps_longitude from public.purchase_submissions where id = '${SUB_BUYER}'`,
    );
    await unchanged(async () => {
      const again = await rest(
        "POST",
        "purchase_submissions?on_conflict=id",
        tokens.buyer,
        sub,
        IGNORE,
      );
      assert.ok([200, 201].includes(again.status), again.text);
      console.log(`  buyer submission re-send: ${again.status}`);
      const item = (extra) => ({
        id: randomUUID(),
        name: `Probe ${stamp}`,
        unit: "pack",
        created_by: ACCOUNTS.buyer.id,
        active: true,
        reorder_threshold: 0,
        target_stock: 0,
        ...extra,
      });
      for (const [what, extra] of [
        ["created_by of another user", { created_by: ACCOUNTS.buyer2.id }],
        ["active false", { active: false }],
        ["reorder_threshold 5", { reorder_threshold: 5 }],
      ]) {
        const res = await rest(
          "POST",
          "items",
          tokens.buyer,
          item(extra),
          "return=minimal",
        );
        assert.equal(res.status, 403, `${what}: ${res.text}`);
        assert.equal(res.code, "42501", what);
      }
      const resend = await rest(
        "POST",
        "items?on_conflict=id",
        tokens.buyer,
        {
          id: ITEM_SUGAR,
          name: "Sugar 1kg",
          unit: "pack",
          created_by: ACCOUNTS.buyer.id,
          active: true,
          reorder_threshold: 0,
          target_stock: 0,
        },
        IGNORE,
      );
      console.log(
        `  buyer re-send of the buyer-created item (on_conflict=id): ${resend.status} ${resend.code ?? ""} ${resend.message ?? ""}`,
      );
      const plain = await rest(
        "POST",
        "items",
        tokens.buyer,
        {
          id: ITEM_SUGAR,
          name: "Sugar 1kg",
          unit: "pack",
          created_by: ACCOUNTS.buyer.id,
          active: true,
          reorder_threshold: 0,
          target_stock: 0,
        },
        "return=minimal",
      );
      console.log(
        `  buyer re-send of the buyer-created item (plain insert): ${plain.status} ${plain.code ?? ""} ${plain.message ?? ""}`,
      );
      assert.equal(resend.status, RESEND_ITEM.status, resend.text);
      assert.equal(plain.status, RESEND_ITEM.plain, plain.text);
    });
  });

  test("PATCH and DELETE are refused and change nothing", async () => {
    const targets = {
      sales: `id=eq.${SALE_A}`,
      sale_lines: `id=eq.${LINE_A}`,
      refunds: `id=eq.${REFUND_A}`,
      shifts: `id=eq.${SHIFT_A}`,
    };
    const patches = {
      sales: { payment_method: "card" },
      sale_lines: { quantity: 99 },
      refunds: { quantity: 99 },
      shifts: { opening_float: 1 },
    };
    await unchanged(async () => {
      for (const [table, filter] of Object.entries(targets)) {
        const patch = await rest(
          "PATCH",
          `${table}?${filter}`,
          tokens.cashier,
          patches[table],
          "return=minimal",
        );
        const del = await rest(
          "DELETE",
          `${table}?${filter}`,
          tokens.cashier,
          undefined,
          "return=minimal",
        );
        console.log(
          `  ${table}: PATCH ${patch.status} ${patch.code ?? ""}, DELETE ${del.status} ${del.code ?? ""}`,
        );
        for (const [verb, res] of [
          ["PATCH", patch],
          ["DELETE", del],
        ])
          assert.ok(
            res.status === 403 && res.code === "42501",
            `${table} ${verb}: expected 403 42501, got ${res.status} ${res.text}`,
          );
      }
    });
  });

  test("a deactivated Cashier changes nothing", async () => {
    const SALE_I = "5eed5000-0000-4000-8000-000000000001";
    await unchanged(async () => {
      const resend = await rest(
        "POST",
        "sales?on_conflict=id",
        tokens.inactive,
        salePayload(SALE_I),
        IGNORE,
      );
      console.log(
        `  inactive cashier re-send of own sale: ${resend.status} ${resend.code ?? ""}`,
      );
      assert.ok(
        resend.status === 403 && resend.code === "42501",
        `expected 403 42501, got ${resend.status} ${resend.text}`,
      );
      const insert = await rest(
        "POST",
        "sales",
        tokens.inactive,
        {
          id: randomUUID(),
          cashier_id: ACCOUNTS.inactive.id,
          shift_id: "5eed4000-0000-4000-8000-000000000003",
          device_time: new Date().toISOString(),
          payment_method: "cash",
        },
        "return=minimal",
      );
      console.log(
        `  inactive cashier new sale: ${insert.status} ${insert.code ?? ""}`,
      );
      assert.equal(insert.status, 403, insert.text);
      assert.equal(insert.code, "42501");
    });
  });
});

describe("the script refuses a hosted API_URL", () => {
  test("exits non-zero before any request and prints the URL", () => {
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      encoding: "utf8",
      env: {
        ...process.env,
        API_URL: "https://example.supabase.co",
        ANON_KEY: "x",
        SERVICE_ROLE_KEY: "x",
      },
    });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /https:\/\/example\.supabase\.co/);
  });
});

// Observed (#22): re-sending the seeded buyer-created item with the allowed values. With
// on_conflict=id and ignore-duplicates it is 201 and adds nothing; a plain insert is 409 on
// items_pkey.
const RESEND_ITEM = { status: 201, plain: 409 };
