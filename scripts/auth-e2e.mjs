// Auth and seed tests (#21), against the local Supabase stack. Node built-ins only.
// Run with `pnpm test:auth` after `supabase start` and `supabase db reset`.
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script refuses to run unless API_URL is the local stack: it
// creates and deletes users and fires wrong-password attempts. Every user it creates is deleted
// again, and the seed is only re-run (idempotent), so it can run twice in a row.
//
// Verified against the local stack (CLI 3.1.0). One deviation from the issue: the flag
// `[auth.email] enable_signup`, which this CLI maps to "email provider disabled" (it also
// blocks password sign-in), so it must not be set to false.
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

function assertLocal(apiUrl) {
  let url;
  try {
    url = new URL(apiUrl);
  } catch {
    url = undefined;
  }
  const hosts = ["localhost", "127.0.0.1", "[::1]"];
  if (!url || !hosts.includes(url.hostname) || url.port !== API_PORT) {
    console.error(
      `auth-e2e refuses to run: API_URL ${apiUrl} is not the local Supabase stack ` +
        `(hostname localhost, 127.0.0.1 or [::1], port ${API_PORT})`,
    );
    process.exit(1);
  }
}

const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
assertLocal(API_URL);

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
const rpc = (name, token, args = {}) =>
  post(`/rest/v1/rpc/${name}`, token ? bearer(token) : anon, args);
const get = (table, token) =>
  call(`/rest/v1/${table}?select=*`, { headers: bearer(token) });
const adminUsers = async () => {
  const res = await call("/auth/v1/admin/users?per_page=1000", {
    headers: service,
  });
  assert.equal(res.status, 200, res.text);
  return res.json.users;
};
const createUser = (email, password) =>
  post("/auth/v1/admin/users", service, {
    email,
    password,
    email_confirm: true,
  });
const deleteUser = (id) =>
  call(`/auth/v1/admin/users/${id}`, { method: "DELETE", headers: service });

// ---- the README table is the source of the accounts and passwords ----
const ACCOUNTS = {};
for (const m of read("README.md").matchAll(
  /^\|\s*(Admin|Buyer 2|Buyer|Cashier 2|Cashier|Inactive)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm,
)) {
  ACCOUNTS[m[1].toLowerCase().replace(" ", "")] = {
    email: m[2],
    password: m[3],
  };
}

// ---- database access through the Supabase db container ----
const psqlArgs = ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres"];
const query = (sql) =>
  execFileSync("docker", [...psqlArgs, "-tA", "-c", sql], {
    encoding: "utf8",
  }).trim();
const COUNT_TABLES = [
  "auth.users",
  "auth.identities",
  "public.profiles",
  "public.items",
  "public.purchase_submissions",
  "public.inventory_batches",
  "public.shifts",
  "public.sales",
  "public.sale_lines",
  "public.sale_line_allocations",
  "public.sale_line_shortfalls",
  "public.flags",
  "public.refunds",
  "public.refund_allocations",
];
const COUNT_SQL = `select concat_ws(',', ${COUNT_TABLES.map((t) => `(select count(*) from ${t})`).join(", ")})`;
// The batch rows and the closed shift, which a re-run of the seed must leave as they are.
const STATE_SQL =
  "select (select string_agg(id || ':' || quantity_remaining || ':' || status, ',' order by id) from public.inventory_batches) || '|' || (select concat_ws(':', closed_at, expected_cash, recalculated_at) from public.shifts where id = '5eed4000-0000-4000-8000-000000000002')";
const SEED = read("supabase/seed.sql");
const runSql = (input) =>
  spawnSync("docker", [...psqlArgs, "-v", "ON_ERROR_STOP=1"], {
    encoding: "utf8",
    input,
  });

const tokens = {};
const toDelete = [];
const stamp = randomUUID().slice(0, 8);

before(async () => {
  assert.deepEqual(
    Object.keys(ACCOUNTS).sort(),
    ["admin", "buyer", "buyer2", "cashier", "cashier2", "inactive"],
    "README table has the six accounts",
  );
  for (const [role, a] of Object.entries(ACCOUNTS)) {
    const res = await signIn(a.email, a.password);
    assert.equal(res.status, 200, `${role} signs in: ${res.text}`);
    tokens[role] = res.json.access_token;
  }
});

const cleanup = async () => {
  while (toDelete.length) await deleteUser(toDelete.pop());
};

after(async () => {
  await cleanup();
  const left = (await adminUsers()).filter((u) => u.email.includes(stamp));
  assert.equal(left.length, 0, "the script deleted every user it created");
});

describe("config.toml", () => {
  test("auth settings", () => {
    assert.equal(config.auth.enable_signup, false);
    assert.equal(config.auth.enable_anonymous_sign_ins, false);
    assert.equal(config.auth.minimum_password_length, 8);
    assert.equal(config.auth.password_requirements, "");
    assert.equal(config["auth.email"].enable_confirmations, false);
    assert.equal(config["auth.email"].double_confirm_changes, true);
    // Deviation from the issue, see the top of this file.
    assert.notEqual(config["auth.email"].enable_signup, false);
  });
  test("seed is wired and no remotes section exists", () => {
    assert.equal(config["db.seed"].enabled, true);
    assert.deepEqual(config["db.seed"].sql_paths, ["./seed.sql"]);
    assert.ok(
      !Object.keys(config).some((s) => s.startsWith("remotes")),
      "no [remotes.*] section",
    );
  });
  test("every README password has the minimum length", () => {
    for (const [role, a] of Object.entries(ACCOUNTS))
      assert.ok(
        a.password.length >= config.auth.minimum_password_length,
        `${role} password length`,
      );
  });
});

describe("sign-up is closed", () => {
  test("sign-up returns 422 signup_disabled and creates no user", async () => {
    const count = (await adminUsers()).length;
    const email = `new-${stamp}@fifostockpos.test`;
    const res = await post("/auth/v1/signup", anon, {
      email,
      password: "a-long-password-1",
    });
    assert.equal(res.status, 422, res.text);
    assert.equal(res.code, "signup_disabled");
    const users = await adminUsers();
    assert.equal(users.length, count);
    assert.ok(!users.some((u) => u.email === email));
  });
  test("anonymous sign-up returns 422 and creates no user", async () => {
    const count = (await adminUsers()).length;
    const res = await post("/auth/v1/signup", anon, {});
    assert.equal(res.status, 422, res.text);
    assert.ok(
      ["anonymous_provider_disabled", "signup_disabled"].includes(res.code),
      res.text,
    );
    assert.equal((await adminUsers()).length, count);
  });
  test("one-time-password sign-in does not create a user", async () => {
    const count = (await adminUsers()).length;
    const email = `otp-${stamp}@fifostockpos.test`;
    const res = await post("/auth/v1/otp", anon, { email, create_user: true });
    assert.ok(res.status >= 400 && res.status < 500, res.text);
    assert.equal(res.code, "signup_disabled");
    const users = await adminUsers();
    assert.equal(users.length, count);
    assert.ok(!users.some((u) => u.email === email));
  });
});

describe("user creation with the service key", () => {
  test("works with a valid password", async () => {
    const res = await createUser(
      `svc-${stamp}@fifostockpos.test`,
      "a-long-password-1",
    );
    assert.equal(res.status, 200, res.text);
    toDelete.push(res.json.id);
  });
  test("7 characters is weak_password, 8 is accepted", async () => {
    const count = (await adminUsers()).length;
    const weak = await createUser(`w7-${stamp}@fifostockpos.test`, "1234567");
    assert.equal(weak.status, 422, weak.text);
    assert.equal(weak.code, "weak_password");
    assert.equal((await adminUsers()).length, count);
    const ok = await createUser(`w8-${stamp}@fifostockpos.test`, "12345678");
    assert.equal(ok.status, 200, ok.text);
    toDelete.push(ok.json.id);
  });
  test("a signed-in user cannot set a 7 character password", async () => {
    const res = await post(
      "/auth/v1/user",
      bearer(tokens.cashier),
      { password: "short12" },
      "PUT",
    );
    assert.equal(res.status, 422, res.text);
    assert.equal(res.code, "weak_password");
    const again = await signIn(
      ACCOUNTS.cashier.email,
      ACCOUNTS.cashier.password,
    );
    assert.equal(again.status, 200, "the old password still signs in");
  });
});

describe("sign-in", () => {
  for (const [key, role] of [
    ["admin", "admin"],
    ["buyer", "buyer"],
    ["buyer2", "buyer"],
    ["cashier", "cashier"],
    ["cashier2", "cashier"],
  ])
    test(`${key} gets current_app_role ${role}`, async () => {
      assert.ok(tokens[key]);
      const res = await rpc("current_app_role", tokens[key]);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json, role);
    });
  test("the inactive user signs in and has no role", async () => {
    assert.ok(tokens.inactive);
    const res = await rpc("current_app_role", tokens.inactive);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json, null);
  });
  test("a wrong password is 400 invalid_credentials for each account", async () => {
    for (const [role, a] of Object.entries(ACCOUNTS)) {
      const res = await signIn(a.email, `${a.password}-wrong`);
      assert.equal(res.status, 400, `${role}: ${res.text}`);
      assert.equal(res.code, "invalid_credentials");
      assert.equal(res.json.access_token, undefined);
    }
  });
  test("an unknown email gets the same answer", async () => {
    const res = await signIn(
      `nobody-${stamp}@fifostockpos.test`,
      "whatever-123",
    );
    assert.equal(res.status, 400, res.text);
    assert.equal(res.code, "invalid_credentials");
  });
  test("an empty password or empty email is a 4xx without a token", async () => {
    for (const [email, password] of [
      [ACCOUNTS.admin.email, ""],
      ["", ACCOUNTS.admin.password],
    ]) {
      const res = await signIn(email, password);
      assert.ok(res.status >= 400 && res.status < 500, res.text);
      assert.equal(res.json.access_token, undefined);
    }
  });
  test("an upper case email signs in", async () => {
    const res = await signIn(
      ACCOUNTS.admin.email.toUpperCase(),
      ACCOUNTS.admin.password,
    );
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.access_token);
  });
  test("current_app_role with only the anon key is null", async () => {
    const res = await rpc("current_app_role", null);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json, null);
  });
});

describe("the inactive user cannot get data", () => {
  const hidden = [
    "items",
    "purchase_submissions",
    "inventory_batches",
    "sales",
    "sale_lines",
    "sale_line_allocations",
    "sale_line_shortfalls",
    "flags",
    "refunds",
    "refund_allocations",
    "stock_adjustments",
    "my_shifts",
    "admin_shifts",
    "item_prices",
    "admin_low_stock",
    "admin_shopping_list",
  ];
  const adminRows = {
    items: 3,
    purchase_submissions: 4,
    inventory_batches: 2,
    item_prices: 3,
    admin_low_stock: 1,
    admin_shopping_list: 2,
    sales: 6,
    sale_lines: 7,
    sale_line_allocations: 7,
    sale_line_shortfalls: 1,
    flags: 5,
    refunds: 2,
    refund_allocations: 2,
    admin_shifts: 3,
  };
  test("every table and view is empty for the inactive user", async () => {
    for (const name of hidden) {
      const res = await get(name, tokens.inactive);
      assert.equal(res.status, 200, `${name}: ${res.text}`);
      assert.deepEqual(res.json, [], name);
    }
  });
  test("the admin sees rows, so the empty result is hiding", async () => {
    for (const [name, n] of Object.entries(adminRows)) {
      const res = await get(name, tokens.admin);
      assert.equal(res.status, 200, `${name}: ${res.text}`);
      assert.equal(res.json.length, n, name);
    }
  });
  test("the inactive user reads only their own profile", async () => {
    const res = await get("profiles", tokens.inactive);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.length, 1);
    assert.equal(res.json[0].active, false);
  });
  test("admin functions and writes are 403 42501", async () => {
    const id = "5eed2000-0000-4000-8000-000000000003";
    const calls = {
      approve_submission: { submission_id: id, selling_price: 100 },
      reject_submission: { submission_id: id, reason: "no" },
      resolve_flag: { flag_id: id, note: "no" },
      recalculate_shift: { shift_id: id },
      adjust_stock: {
        batch_id: id,
        quantity_change: -1,
        category: "damaged",
        reason: "no",
      },
      close_shift: { shift_id: id, counted_cash: 0 },
      admin_profit_report: {
        period: "day",
        start_date: "2026-01-01",
        end_date: "2026-01-02",
      },
      admin_profit_report_items: {
        start_date: "2026-01-01",
        end_date: "2026-01-02",
      },
    };
    for (const [name, args] of Object.entries(calls)) {
      const res = await rpc(name, tokens.inactive, args);
      assert.equal(res.status, 403, `${name}: ${res.text}`);
      assert.equal(res.json.code, "42501", name);
    }
    const ins = await post("/rest/v1/items", bearer(tokens.inactive), {
      id: randomUUID(),
      name: `Nope ${stamp}`,
      unit: "bag",
    });
    assert.equal(ins.status, 403, ins.text);
    assert.equal(ins.json.code, "42501");
    const sub = await call(
      `/rest/v1/purchase_submissions?id=eq.${id}&select=status`,
      { headers: bearer(tokens.admin) },
    );
    assert.deepEqual(sub.json, [{ status: "pending" }]);
    const batch = await call(
      `/rest/v1/inventory_batches?source_submission_id=eq.${id}&select=id`,
      { headers: bearer(tokens.admin) },
    );
    assert.deepEqual(batch.json, []);
  });
  test("contrast: the active cashier sees prices but no batches", async () => {
    assert.equal((await get("item_prices", tokens.cashier)).json.length, 3);
    assert.equal(
      (await get("inventory_batches", tokens.cashier)).json.length,
      0,
    );
  });
});

describe("each user reads only their own rows", () => {
  const ids = async (table, token) =>
    (await get(table, token)).json.map((row) => row.id).sort();
  const sales = (...n) =>
    n.map((i) => `5eed5000-0000-4000-8000-00000000000${i}`);
  test("cashier 1 reads sales 5 and 6, their lines, refund and shift", async () => {
    assert.deepEqual(await ids("sales", tokens.cashier), sales(5, 6));
    assert.equal((await get("sale_lines", tokens.cashier)).json.length, 2);
    assert.equal((await get("refunds", tokens.cashier)).json.length, 1);
    const shifts = (await get("my_shifts", tokens.cashier)).json;
    assert.equal(shifts.length, 1);
    assert.equal(shifts[0].closed_at, null);
  });
  test("cashier 2 reads sales 2 to 4, their lines, refund and shift", async () => {
    assert.deepEqual(await ids("sales", tokens.cashier2), sales(2, 3, 4));
    assert.equal((await get("sale_lines", tokens.cashier2)).json.length, 4);
    assert.equal((await get("refunds", tokens.cashier2)).json.length, 1);
    const shifts = (await get("my_shifts", tokens.cashier2)).json;
    assert.equal(shifts.length, 1);
    assert.notEqual(shifts[0].closed_at, null);
    assert.equal(Number(shifts[0].counted_cash), 311000);
    assert.ok(!("expected_cash" in shifts[0]), "no expected_cash key");
  });
  test("neither cashier reads flags or batches", async () => {
    for (const token of [tokens.cashier, tokens.cashier2])
      for (const name of ["flags", "inventory_batches"])
        assert.deepEqual((await get(name, token)).json, [], name);
  });
  test("buyers read their own submissions and all items", async () => {
    assert.equal(
      (await get("purchase_submissions", tokens.buyer)).json.length,
      3,
    );
    assert.deepEqual(await ids("purchase_submissions", tokens.buyer2), [
      "5eed2000-0000-4000-8000-000000000004",
    ]);
    for (const token of [tokens.buyer, tokens.buyer2])
      assert.equal((await get("items", token)).json.length, 3);
  });
});

describe("seed", () => {
  const FRESH = "6,6,6,3,4,2,3,6,7,7,1,5,2,2";
  // The counts include every user, so remove the ones created above first.
  before(cleanup);
  test("a second run adds nothing and the users still sign in", async () => {
    assert.equal(query(COUNT_SQL), FRESH);
    const state = query(STATE_SQL);
    assert.match(
      state,
      /^5eed3000-0000-4000-8000-000000000001:0:depleted,5eed3000-0000-4000-8000-000000000002:19:active\|/,
    );
    const run = runSql(SEED);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(query(COUNT_SQL), FRESH);
    assert.equal(query(STATE_SQL), state);
    for (const [role, a] of Object.entries(ACCOUNTS)) {
      const res = await signIn(a.email, a.password);
      assert.equal(res.status, 200, `${role}: ${res.text}`);
    }
  });
  test("the guard refuses a database that is not local", () => {
    const run = runSql(`set app.settings.jwt_secret = 'not-local';\n${SEED}`);
    assert.notEqual(run.status, 0);
    assert.match(run.stdout + run.stderr, /not the local Supabase stack/);
    assert.equal(query(COUNT_SQL), FRESH);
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
