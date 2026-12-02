// HTTP tests for the admin-users Edge Function (#44), against the local Supabase stack.
// Node built-ins only. Run with `pnpm test:users` after `supabase start`, `supabase db reset`
// and, in its own terminal, `supabase functions serve` (left running).
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script creates its own users (email prefix e2e-users-) and
// removes them at the end, and at the start it removes what an earlier, aborted run left, so
// it can run twice in a row. One test installs a temporary trigger through
// `docker exec <db container> psql` to force a failure of the profile step of `create`
// (DB_CONTAINER overrides the container name) and drops it again.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const PASSWORD = "e2e-password-123456";
const PREFIX = "e2e-users-";
const DB_CONTAINER = process.env.DB_CONTAINER ?? "supabase_db_fifostockpos";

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
const FN_URL = `${API_URL}/functions/v1/admin-users`;
const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const JSON_TYPE = { "content-type": "application/json" };

// The function server must be running: `supabase functions serve`.
try {
  const res = await fetch(FN_URL, { method: "GET" });
  if (res.status === 404 || res.status >= 500)
    throw new Error(`HTTP ${res.status}`);
} catch {
  console.error(
    `${FN_URL} does not answer. Start the function server in its own terminal with ` +
      "`supabase functions serve` and run this script again.",
  );
  process.exit(1);
}

// Every response of the function, to search it for the service key at the end.
const seen = [];

async function call(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${API_URL}${path}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json, headers: res.headers };
}

const post = (path, headers, payload) =>
  call(path, {
    method: "POST",
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });

/** One call of the Edge Function. `token` null: no Authorization header. */
async function fn(token, payload, { method = "POST", raw } = {}) {
  const headers = { apikey: ANON_KEY, ...JSON_TYPE };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await call("/functions/v1/admin-users", {
    method,
    headers,
    body: method === "GET" ? undefined : (raw ?? JSON.stringify(payload)),
  });
  seen.push({
    text: res.text,
    headers: [...res.headers.entries()]
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n"),
  });
  return res;
}

const signIn = (email, password) =>
  post(
    "/auth/v1/token?grant_type=password",
    { apikey: ANON_KEY },
    {
      email,
      password,
    },
  );

const rest = async (query, headers = service) => {
  const res = await call(`/rest/v1/${query}`, { headers });
  assert.equal(res.status, 200, res.text);
  return res.json;
};

const profileOf = async (id) => (await rest(`profiles?id=eq.${id}`))[0];
const authUserByEmail = async (email) => {
  const res = await call("/auth/v1/admin/users?per_page=1000", {
    headers: service,
  });
  assert.equal(res.status, 200, res.text);
  return res.json.users.find((u) => u.email === email.toLowerCase());
};

const psql = (sql) =>
  execSync(
    `docker exec -i ${DB_CONTAINER} psql -U postgres -d postgres -v ON_ERROR_STOP=1`,
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );

const emails = new Set();
const fresh = (label) => {
  const email = `${PREFIX}${label}-${randomUUID().slice(0, 8)}@example.com`;
  emails.add(email);
  return email;
};

/** A user made directly with the Admin API (not through the function), with a token. */
async function makeUser(label, role, { active = true } = {}) {
  const email = fresh(label);
  const made = await post("/auth/v1/admin/users", service, {
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  assert.equal(made.status, 200, made.text);
  const id = made.json.id;
  const patch = {};
  if (role) patch.role = role;
  if (!active) patch.active = false;
  if (Object.keys(patch).length) {
    const res = await call(`/rest/v1/profiles?id=eq.${id}`, {
      method: "PATCH",
      headers: { ...service, ...JSON_TYPE },
      body: JSON.stringify(patch),
    });
    assert.equal(res.status, 204, res.text);
  }
  const token = await signIn(email, PASSWORD);
  assert.equal(token.status, 200, token.text);
  return { id, email, token: token.json.access_token };
}

async function removeE2eUsers() {
  const res = await call("/auth/v1/admin/users?per_page=1000", {
    headers: service,
  });
  for (const u of res.json?.users ?? []) {
    if (u.email?.startsWith(PREFIX))
      await call(`/auth/v1/admin/users/${u.id}`, {
        method: "DELETE",
        headers: service,
      });
  }
}

const adminCount = async () =>
  (await rest("profiles?role=eq.admin&active=eq.true&select=id")).length;

describe("admin-users Edge Function", () => {
  let A; // active Admin (the caller of most tests)
  let B; // second active Admin
  let inactiveAdmin;
  let buyer;
  let cashier;
  let noRole;
  let target; // a user without a role, the usual victim
  let itemId;

  before(async () => {
    await removeE2eUsers();
    A = await makeUser("a", "admin");
    B = await makeUser("b", "admin");
    inactiveAdmin = await makeUser("ia", "admin", { active: false });
    buyer = await makeUser("buyer", "buyer");
    cashier = await makeUser("cashier", "cashier");
    noRole = await makeUser("norole", null);
    target = await makeUser("target", null);
  });

  after(async () => {
    try {
      psql(
        "drop trigger if exists e2e_fail_profile on public.profiles; drop function if exists public.e2e_fail_profile();" +
          "drop trigger if exists e2e_fail_name on public.profiles; drop function if exists public.e2e_fail_name();",
      );
    } catch {
      // Docker may be unreachable; the trigger exists only during one test.
    }
    if (itemId)
      await call(`/rest/v1/items?id=eq.${itemId}`, {
        method: "DELETE",
        headers: service,
      });
    await removeE2eUsers();
  });

  describe("caller check", () => {
    test("no Authorization header: 401", async () => {
      const res = await fn(null, { action: "list" });
      assert.equal(res.status, 401, res.text);
    });

    test("the anon key as bearer is not accepted", async () => {
      const res = await fn(ANON_KEY, { action: "list" });
      assert.ok([401, 403].includes(res.status), `${res.status} ${res.text}`);
    });

    test("Buyer, Cashier, no role and inactive Admin: 403 forbidden, nothing created or changed", async () => {
      const callers = { buyer, cashier, noRole, inactiveAdmin };
      for (const [name, who] of Object.entries(callers)) {
        const email = fresh(`denied-${name}`);
        const before = await rest(`profiles?id=eq.${target.id}`);
        const calls = [
          { action: "list" },
          { action: "create", email, password: PASSWORD, role: "buyer" },
          {
            action: "reset_password",
            id: target.id,
            password: "another-pass-1",
          },
          { action: "set_role", id: target.id, role: "cashier" },
          { action: "set_active", id: target.id, active: false },
          { action: "set_display_name", id: target.id, display_name: "Nope" },
        ];
        for (const body of calls) {
          const res = await fn(who.token, body);
          assert.equal(res.status, 403, `${name} ${body.action}: ${res.text}`);
          assert.equal(res.json.code, "forbidden");
        }
        assert.equal(await authUserByEmail(email), undefined, name);
        assert.deepEqual(await rest(`profiles?id=eq.${target.id}`), before);
        assert.equal((await signIn(target.email, PASSWORD)).status, 200);
      }
    });

    test("the caller is the token's user: an actor or actor_id in the body is ignored", async () => {
      // A buyer naming an Admin as actor is still a buyer.
      for (const field of ["actor", "actor_id"]) {
        const res = await fn(buyer.token, {
          action: "set_role",
          id: target.id,
          role: "admin",
          [field]: A.id,
        });
        assert.equal(res.status, 403, res.text);
      }
      assert.equal((await profileOf(target.id)).role, null);
      // An Admin naming another Admin as actor is still the one who calls: self rule applies.
      const res = await fn(A.token, {
        action: "set_active",
        id: A.id,
        active: false,
        actor: B.id,
        actor_id: B.id,
      });
      assert.equal(res.status, 409, res.text);
      assert.equal(res.json.code, "cannot_modify_self");
      assert.equal((await profileOf(A.id)).active, true);
    });

    test("wrong method 405, unknown action 400, body that is not JSON 400", async () => {
      const get = await fn(A.token, undefined, { method: "GET" });
      assert.equal(get.status, 405, get.text);
      assert.equal(get.json.code, "method_not_allowed");
      const unknown = await fn(A.token, {
        action: "delete_user",
        id: target.id,
      });
      assert.equal(unknown.status, 400, unknown.text);
      assert.equal(unknown.json.code, "unknown_action");
      const missing = await fn(A.token, {});
      assert.equal(missing.status, 400, missing.text);
      assert.equal(missing.json.code, "unknown_action");
      const notJson = await fn(A.token, undefined, { raw: "not json {" });
      assert.equal(notJson.status, 400, notJson.text);
      assert.equal(notJson.json.code, "bad_request");
    });
  });

  describe("list", () => {
    test("every user, sorted active first then by email, with self", async () => {
      const res = await fn(A.token, { action: "list" });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.self, A.id);
      const users = res.json.users;
      for (const u of users)
        assert.deepEqual(Object.keys(u).sort(), [
          "active",
          "created_at",
          "display_name",
          "email",
          "id",
          "role",
        ]);
      // Made by the Admin API: no name, so null.
      for (const made of [A, buyer, noRole])
        assert.equal(users.find((u) => u.id === made.id).display_name, null);
      // Made by the Admin API (like the Dashboard or the seed), not by the function.
      for (const made of [A, B, buyer, cashier, noRole, inactiveAdmin]) {
        const row = users.find((u) => u.id === made.id);
        assert.ok(row, `${made.email} is listed`);
        assert.equal(row.email, made.email);
      }
      assert.equal(users.find((u) => u.id === noRole.id).role, null);
      assert.equal(users.find((u) => u.id === inactiveAdmin.id).active, false);
      assert.equal(users.find((u) => u.id === A.id).role, "admin");
      // Same set as the auth users.
      const authUsers = await call("/auth/v1/admin/users?per_page=200", {
        headers: service,
      });
      assert.deepEqual(
        users.map((u) => u.id).sort(),
        authUsers.json.users.map((u) => u.id).sort(),
      );
      // Sorted.
      const sorted = [...users].sort(
        (x, y) =>
          Number(y.active) - Number(x.active) ||
          (x.email < y.email ? -1 : x.email > y.email ? 1 : 0),
      );
      assert.deepEqual(users, sorted);
      assert.ok(users.length <= 200);
    });
  });

  describe("create", () => {
    test("invalid email, short password, missing or unknown role", async () => {
      const ok = fresh("invalid");
      const cases = [
        [{ email: "", password: PASSWORD, role: "buyer" }, "invalid_email"],
        [{ email: "abc", password: PASSWORD, role: "buyer" }, "invalid_email"],
        [{ email: "a@b", password: PASSWORD, role: "buyer" }, "invalid_email"],
        [{ password: PASSWORD, role: "buyer" }, "invalid_email"],
        [{ email: 5, password: PASSWORD, role: "buyer" }, "invalid_email"],
        [{ email: ok, password: "1234567", role: "buyer" }, "weak_password"],
        [{ email: ok, role: "buyer" }, "weak_password"],
        [{ email: ok, password: PASSWORD }, "invalid_role"],
        [{ email: ok, password: PASSWORD, role: null }, "invalid_role"],
        [{ email: ok, password: PASSWORD, role: "owner" }, "invalid_role"],
      ];
      for (const [fields, code] of cases) {
        const res = await fn(A.token, { action: "create", ...fields });
        assert.equal(res.status, 400, `${code}: ${res.text}`);
        assert.equal(res.json.code, code);
      }
      assert.equal(await authUserByEmail(ok), undefined);
    });

    test("success: trimmed, lowercased, 201, the user signs in with the temporary password", async () => {
      for (const role of ["admin", "buyer", "cashier"]) {
        const email = fresh(`new-${role}`);
        const res = await fn(A.token, {
          action: "create",
          email: `  ${email.toUpperCase()} `,
          password: PASSWORD,
          role,
        });
        assert.equal(res.status, 201, res.text);
        assert.deepEqual(Object.keys(res.json).sort(), [
          "active",
          "display_name",
          "email",
          "id",
          "role",
        ]);
        assert.equal(res.json.display_name, null);
        assert.equal(res.json.email, email);
        assert.equal(res.json.role, role);
        assert.equal(res.json.active, true);
        assert.ok(!res.text.includes(PASSWORD));
        // Sign-up is closed (#21 config unchanged); the function still creates users.
        const token = await signIn(email, PASSWORD);
        assert.equal(token.status, 200, token.text);
        const profile = await call(`/rest/v1/profiles?id=eq.${res.json.id}`, {
          headers: {
            apikey: ANON_KEY,
            Authorization: `Bearer ${token.json.access_token}`,
          },
        });
        assert.deepEqual(
          profile.json.map((p) => [p.role, p.active]),
          [[role, true]],
        );
      }
    });

    test("display_name: trimmed and stored; absent or null stores null; blank or 81 characters is 400 invalid_name and creates nothing", async () => {
      const named = fresh("named");
      const ok = await fn(A.token, {
        action: "create",
        email: named,
        password: PASSWORD,
        role: "buyer",
        display_name: "  Kofi Mensah ",
      });
      assert.equal(ok.status, 201, ok.text);
      assert.equal(ok.json.display_name, "Kofi Mensah");
      assert.equal((await profileOf(ok.json.id)).display_name, "Kofi Mensah");
      const listed = await fn(A.token, { action: "list" });
      assert.equal(
        listed.json.users.find((u) => u.id === ok.json.id).display_name,
        "Kofi Mensah",
      );

      const unnamed = await fn(A.token, {
        action: "create",
        email: fresh("unnamed"),
        password: PASSWORD,
        role: "buyer",
        display_name: null,
      });
      assert.equal(unnamed.status, 201, unnamed.text);
      assert.equal((await profileOf(unnamed.json.id)).display_name, null);

      const profilesBefore = (await rest("profiles?select=id")).length;
      for (const display_name of ["", "   ", "a".repeat(81), "a\nb", 5]) {
        const email = fresh("badname");
        const res = await fn(A.token, {
          action: "create",
          email,
          password: PASSWORD,
          role: "buyer",
          display_name,
        });
        assert.equal(res.status, 400, `${display_name}: ${res.text}`);
        assert.equal(res.json.code, "invalid_name");
        assert.equal(await authUserByEmail(email), undefined);
      }
      assert.equal((await rest("profiles?select=id")).length, profilesBefore);
      // 80 characters is allowed.
      const long = await fn(A.token, {
        action: "create",
        email: fresh("long"),
        password: PASSWORD,
        role: "buyer",
        display_name: "a".repeat(80),
      });
      assert.equal(long.status, 201, long.text);
    });

    test("a name that fails after the user was made deletes the auth user again", async () => {
      const email = fresh("namefail");
      psql(`
        create function public.e2e_fail_name() returns trigger language plpgsql as
          $$ begin raise exception 'e2e forced failure'; end $$;
        create trigger e2e_fail_name before update on public.profiles
          for each row when (old.display_name is null and new.display_name = 'Doomed')
          execute function public.e2e_fail_name();
      `);
      try {
        const res = await fn(A.token, {
          action: "create",
          email,
          password: PASSWORD,
          role: "cashier",
          display_name: "Doomed",
        });
        assert.equal(res.status, 500, res.text);
        assert.equal(await authUserByEmail(email), undefined);
      } finally {
        psql(
          "drop trigger if exists e2e_fail_name on public.profiles; drop function if exists public.e2e_fail_name();",
        );
      }
    });

    test("an email that exists, also in another case: 409 email_exists", async () => {
      const res = await fn(A.token, {
        action: "create",
        email: buyer.email.toUpperCase(),
        password: PASSWORD,
        role: "cashier",
      });
      assert.equal(res.status, 409, res.text);
      assert.equal(res.json.code, "email_exists");
      assert.equal((await profileOf(buyer.id)).role, "buyer");
    });

    test("a failing profile step deletes the auth user again, and the email can be used afterwards", async () => {
      const email = fresh("rollback");
      psql(`
        create function public.e2e_fail_profile() returns trigger language plpgsql as
          $$ begin raise exception 'e2e forced failure'; end $$;
        create trigger e2e_fail_profile before update on public.profiles
          for each row when (old.role is null and new.role = 'cashier')
          execute function public.e2e_fail_profile();
      `);
      try {
        const res = await fn(A.token, {
          action: "create",
          email,
          password: PASSWORD,
          role: "cashier",
        });
        assert.equal(res.status, 500, res.text);
        assert.equal(res.json.code, "server_error");
        assert.equal(await authUserByEmail(email), undefined);
      } finally {
        psql(
          "drop trigger if exists e2e_fail_profile on public.profiles; drop function if exists public.e2e_fail_profile();",
        );
      }
      const again = await fn(A.token, {
        action: "create",
        email,
        password: PASSWORD,
        role: "cashier",
      });
      assert.equal(again.status, 201, again.text);
    });
  });

  describe("reset_password", () => {
    test("weak password 400, unknown id 404", async () => {
      const weak = await fn(A.token, {
        action: "reset_password",
        id: target.id,
        password: "short",
      });
      assert.equal(weak.status, 400, weak.text);
      assert.equal(weak.json.code, "weak_password");
      for (const id of [randomUUID(), "not-a-uuid"]) {
        const res = await fn(A.token, {
          action: "reset_password",
          id,
          password: PASSWORD,
        });
        assert.equal(res.status, 404, res.text);
        assert.equal(res.json.code, "not_found");
      }
    });

    test("the new password works, the old one does not, the profile is unchanged; inactive user and self allowed", async () => {
      const victim = await makeUser("reset", "buyer", { active: false });
      const before = await profileOf(victim.id);
      const res = await fn(A.token, {
        action: "reset_password",
        id: victim.id,
        password: "brand-new-pass-1",
      });
      assert.equal(res.status, 200, res.text);
      assert.ok(!res.text.includes("brand-new-pass-1"));
      assert.equal(
        (await signIn(victim.email, "brand-new-pass-1")).status,
        200,
      );
      assert.equal((await signIn(victim.email, PASSWORD)).status, 400);
      assert.deepEqual(await profileOf(victim.id), before);

      // The caller's own account. The Auth server ends the sessions of a user whose
      // password changed, so this uses its own Admin and signs in again afterwards.
      const self = await makeUser("reset-self", "admin");
      const own = await fn(self.token, {
        action: "reset_password",
        id: self.id,
        password: "own-new-pass-1",
      });
      assert.equal(own.status, 200, own.text);
      assert.equal((await signIn(self.email, "own-new-pass-1")).status, 200);
      assert.equal((await signIn(self.email, PASSWORD)).status, 400);
    });
  });

  describe("set_role", () => {
    test("unknown id 404, missing or null role 400", async () => {
      const unknown = await fn(A.token, {
        action: "set_role",
        id: randomUUID(),
        role: "buyer",
      });
      assert.equal(unknown.status, 404, unknown.text);
      assert.equal(unknown.json.code, "not_found");
      for (const role of [undefined, null, "owner"]) {
        const res = await fn(A.token, {
          action: "set_role",
          id: target.id,
          role,
        });
        assert.equal(res.status, 400, res.text);
        assert.equal(res.json.code, "invalid_role");
      }
      assert.equal((await profileOf(target.id)).role, null);
    });

    test("changes the role; the same role again is 200 and changes nothing", async () => {
      const victim = await makeUser("role", "buyer");
      const res = await fn(A.token, {
        action: "set_role",
        id: victim.id,
        role: "cashier",
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.role, "cashier");
      assert.equal((await profileOf(victim.id)).role, "cashier");
      const before = await profileOf(victim.id);
      const same = await fn(A.token, {
        action: "set_role",
        id: victim.id,
        role: "cashier",
      });
      assert.equal(same.status, 200, same.text);
      assert.deepEqual(await profileOf(victim.id), before);
    });
  });

  describe("set_display_name", () => {
    test("sets, trims, changes and clears the name; own name included", async () => {
      const victim = await makeUser("name", "buyer");
      const set = await fn(A.token, {
        action: "set_display_name",
        id: victim.id,
        display_name: "  Ama O'Neil ",
      });
      assert.equal(set.status, 200, set.text);
      assert.deepEqual(set.json, { id: victim.id, display_name: "Ama O'Neil" });
      assert.equal((await profileOf(victim.id)).display_name, "Ama O'Neil");
      for (const cleared of [null, "", "   "]) {
        await fn(A.token, {
          action: "set_display_name",
          id: victim.id,
          display_name: "Yaw",
        });
        assert.equal((await profileOf(victim.id)).display_name, "Yaw");
        const res = await fn(A.token, {
          action: "set_display_name",
          id: victim.id,
          display_name: cleared,
        });
        assert.equal(res.status, 200, res.text);
        assert.deepEqual(res.json, { id: victim.id, display_name: null });
        assert.equal((await profileOf(victim.id)).display_name, null);
      }
      const self = await fn(A.token, {
        action: "set_display_name",
        id: A.id,
        display_name: "Efua",
      });
      assert.equal(self.status, 200, self.text);
      assert.equal((await profileOf(A.id)).display_name, "Efua");
    });

    test("invalid names are 400 invalid_name and nothing changes", async () => {
      const victim = await makeUser("badname", "buyer");
      await fn(A.token, {
        action: "set_display_name",
        id: victim.id,
        display_name: "Keep",
      });
      for (const display_name of ["a".repeat(81), "a\nb", 5, undefined]) {
        const res = await fn(A.token, {
          action: "set_display_name",
          id: victim.id,
          display_name,
        });
        assert.equal(res.status, 400, `${display_name}: ${res.text}`);
        assert.equal(res.json.code, "invalid_name");
      }
      assert.equal((await profileOf(victim.id)).display_name, "Keep");
    });

    test("a missing or unknown id is 404 not_found, like the other actions", async () => {
      for (const id of [undefined, "not-a-uuid", randomUUID()]) {
        const res = await fn(A.token, {
          action: "set_display_name",
          id,
          display_name: "Ama",
        });
        assert.equal(res.status, 404, `${id}: ${res.text}`);
        assert.equal(res.json.code, "not_found");
      }
    });

    test("non-Admin callers get 403 forbidden and nothing changes; a body actor is ignored", async () => {
      const victim = await makeUser("nameforbid", "buyer");
      for (const who of [buyer, cashier, noRole, inactiveAdmin]) {
        const res = await fn(who.token, {
          action: "set_display_name",
          id: victim.id,
          display_name: "Hacked",
          actor: A.id,
        });
        assert.equal(res.status, 403, res.text);
        assert.equal(res.json.code, "forbidden");
      }
      assert.equal((await profileOf(victim.id)).display_name, null);
    });
  });

  describe("set_active", () => {
    test("anything but a boolean is 400 bad_request", async () => {
      for (const active of [undefined, null, "false", 0, 1]) {
        const res = await fn(A.token, {
          action: "set_active",
          id: target.id,
          active,
        });
        assert.equal(res.status, 400, `${active}: ${res.text}`);
        assert.equal(res.json.code, "bad_request");
      }
      assert.equal((await profileOf(target.id)).active, true);
    });

    test("unknown id 404; works on a user without a role; the same value is 200 and changes nothing", async () => {
      const unknown = await fn(A.token, {
        action: "set_active",
        id: randomUUID(),
        active: false,
      });
      assert.equal(unknown.status, 404, unknown.text);
      const victim = await makeUser("active", null);
      const off = await fn(A.token, {
        action: "set_active",
        id: victim.id,
        active: false,
      });
      assert.equal(off.status, 200, off.text);
      assert.equal((await profileOf(victim.id)).active, false);
      const before = await profileOf(victim.id);
      const again = await fn(A.token, {
        action: "set_active",
        id: victim.id,
        active: false,
      });
      assert.equal(again.status, 200, again.text);
      assert.deepEqual(await profileOf(victim.id), before);
      const on = await fn(A.token, {
        action: "set_active",
        id: victim.id,
        active: true,
      });
      assert.equal(on.status, 200, on.text);
      assert.equal((await profileOf(victim.id)).active, true);
    });

    test("a token from before the deactivation reads no data; after reactivation it reads data again", async () => {
      if ((await rest("items?select=id&limit=1")).length === 0) {
        itemId = randomUUID();
        const res = await call("/rest/v1/items", {
          method: "POST",
          headers: { ...service, ...JSON_TYPE, Prefer: "return=minimal" },
          body: JSON.stringify({
            id: itemId,
            name: "e2e-users item",
            unit: "pc",
            reorder_threshold: 0,
            target_stock: 0,
          }),
        });
        assert.equal(res.status, 201, res.text);
      }
      const victim = await makeUser("deact", "admin");
      const own = {
        apikey: ANON_KEY,
        Authorization: `Bearer ${victim.token}`,
      };
      const tables = ["items", "sales", "purchase_submissions"];
      const read = async (table) => {
        const res = await call(`/rest/v1/${table}?select=id&limit=1`, {
          headers: own,
        });
        return res.status === 200 ? res.json.length : res.status;
      };
      assert.ok((await read("items")) > 0, "an active Admin reads items");

      const off = await fn(A.token, {
        action: "set_active",
        id: victim.id,
        active: false,
      });
      assert.equal(off.status, 200, off.text);
      for (const table of tables) {
        const got = await read(table);
        assert.ok(
          got === 0 || got === 401 || got === 403,
          `${table} after deactivation: ${got}`,
        );
      }
      const profile = await call(`/rest/v1/profiles?id=eq.${victim.id}`, {
        headers: own,
      });
      assert.equal(profile.json[0].active, false);

      const on = await fn(A.token, {
        action: "set_active",
        id: victim.id,
        active: true,
      });
      assert.equal(on.status, 200, on.text);
      assert.ok((await read("items")) > 0, "reads items again");
    });
  });

  describe("self rule and Admins", () => {
    test("self deactivate and self demote: 409 cannot_modify_self, nothing changes", async () => {
      const deact = await fn(A.token, {
        action: "set_active",
        id: A.id,
        active: false,
      });
      assert.equal(deact.status, 409, deact.text);
      assert.equal(deact.json.code, "cannot_modify_self");
      const demote = await fn(A.token, {
        action: "set_role",
        id: A.id,
        role: "buyer",
      });
      assert.equal(demote.status, 409, demote.text);
      assert.equal(demote.json.code, "cannot_modify_self");
      const profile = await profileOf(A.id);
      assert.equal(profile.role, "admin");
      assert.equal(profile.active, true);
      assert.ok((await adminCount()) >= 1);
    });

    test("A deactivates B (allowed), then A deactivating A is still refused; demoting an inactive Admin is allowed", async () => {
      const a = await makeUser("pair-a", "admin");
      const b = await makeUser("pair-b", "admin");
      const off = await fn(a.token, {
        action: "set_active",
        id: b.id,
        active: false,
      });
      assert.equal(off.status, 200, off.text);
      const self = await fn(a.token, {
        action: "set_active",
        id: a.id,
        active: false,
      });
      assert.equal(self.status, 409, self.text);
      assert.equal(self.json.code, "cannot_modify_self");
      const demote = await fn(a.token, {
        action: "set_role",
        id: b.id,
        role: "buyer",
      });
      assert.equal(demote.status, 200, demote.text);
      assert.equal((await profileOf(b.id)).role, "buyer");
      assert.equal((await profileOf(a.id)).active, true);
      assert.ok((await adminCount()) >= 1);
    });

    test("two Admins deactivating each other at the same moment leave an active Admin", async () => {
      for (let round = 0; round < 3; round++) {
        const a = await makeUser("race-a", "admin");
        const b = await makeUser("race-b", "admin");
        const results = await Promise.all([
          fn(a.token, { action: "set_active", id: b.id, active: false }),
          fn(b.token, { action: "set_active", id: a.id, active: false }),
        ]);
        const statuses = results.map((r) => r.status).sort();
        assert.deepEqual(
          statuses,
          [200, 403],
          results.map((r) => r.text).join(" "),
        );
        const refused = results.find((r) => r.status === 403);
        assert.equal(refused.json.code, "forbidden");
        const active = [await profileOf(a.id), await profileOf(b.id)].filter(
          (p) => p.active && p.role === "admin",
        );
        assert.equal(active.length, 1, `round ${round}`);
      }
    });

    test("two Admins demoting each other at the same moment leave an active Admin", async () => {
      for (let round = 0; round < 3; round++) {
        const a = await makeUser("demote-a", "admin");
        const b = await makeUser("demote-b", "admin");
        const results = await Promise.all([
          fn(a.token, { action: "set_role", id: b.id, role: "buyer" }),
          fn(b.token, { action: "set_role", id: a.id, role: "buyer" }),
        ]);
        const statuses = results.map((r) => r.status).sort();
        assert.deepEqual(
          statuses,
          [200, 403],
          results.map((r) => r.text).join(" "),
        );
        const active = [await profileOf(a.id), await profileOf(b.id)].filter(
          (p) => p.active && p.role === "admin",
        );
        assert.equal(active.length, 1, `round ${round}`);
      }
    });
  });

  describe("service key", () => {
    test("appears in no response body or header of any call above", () => {
      assert.ok(seen.length > 50, `only ${seen.length} responses recorded`);
      for (const r of seen) {
        assert.ok(!r.text.includes(SERVICE_ROLE_KEY), r.text);
        assert.ok(!r.headers.includes(SERVICE_ROLE_KEY), r.headers);
      }
    });

    test("appears in no file under apps/mobile/, and SERVICE_ROLE appears in none", () => {
      const skip = new Set(["node_modules", ".expo", "dist", "build", ".git"]);
      const root = new URL("../apps/mobile/", import.meta.url);
      const hits = [];
      let files = 0;
      const walk = (dir) => {
        for (const name of readdirSync(dir)) {
          if (skip.has(name)) continue;
          const path = join(dir, name);
          if (statSync(path).isDirectory()) {
            walk(path);
            continue;
          }
          if (!/\.(tsx?|jsx?|mjs|cjs|json|md|ya?ml|toml|env.*|txt)$/.test(name))
            continue;
          files++;
          const text = readFileSync(path, "utf8");
          if (text.includes(SERVICE_ROLE_KEY) || text.includes("SERVICE_ROLE"))
            hits.push(path);
        }
      };
      walk(root.pathname.replace(/^\/([A-Za-z]:)/, "$1"));
      assert.ok(files > 50, `only ${files} files searched`);
      assert.deepEqual(hits, []);
    });
  });
});
