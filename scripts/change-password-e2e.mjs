// HTTP tests for the change-password Edge Function (#71), against the local Supabase stack.
// Node built-ins only. Run with `pnpm test:password` after `supabase start`, `supabase db reset`
// and, in its own terminal, `supabase functions serve` (left running).
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script creates its own users (email prefix e2e-pw-) and removes
// them at the end, and at the start it removes what an earlier, aborted run left.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

const PASSWORD = "e2e-password-123456";
const NEW_PASSWORD = "e2e-new-password-654321";
const PREFIX = "e2e-pw-";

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

const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
const JSON_TYPE = { "content-type": "application/json" };

try {
  const res = await fetch(`${API_URL}/functions/v1/change-password`, {
    method: "GET",
  });
  if (res.status === 404 || res.status >= 500)
    throw new Error(`HTTP ${res.status}`);
} catch {
  console.error(
    `${API_URL}/functions/v1/change-password does not answer. Start the function server in its ` +
      "own terminal with `supabase functions serve` and run this script again.",
  );
  process.exit(1);
}

// Every response of the function, to search it for passwords and the service key at the end.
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
  const res = await call("/functions/v1/change-password", {
    method,
    headers,
    body: method === "GET" ? undefined : (raw ?? JSON.stringify(payload)),
  });
  seen.push(res.text);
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

const refresh = (refreshToken) =>
  post(
    "/auth/v1/token?grant_type=refresh_token",
    { apikey: ANON_KEY },
    {
      refresh_token: refreshToken,
    },
  );

const auditRows = async (id) => {
  const res = await call(
    `/rest/v1/audit_log?action=eq.user_password_changed&actor_id=eq.${id}&select=*`,
    { headers: service },
  );
  assert.equal(res.status, 200, res.text);
  return res.json;
};

const emails = new Set();
const fresh = (label) => {
  const email = `${PREFIX}${label}-${randomUUID().slice(0, 8)}@example.com`;
  emails.add(email);
  return email;
};

/** A user made with the Admin API, with a session. */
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
  return {
    id,
    email,
    token: token.json.access_token,
    refreshToken: token.json.refresh_token,
  };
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

describe("change-password Edge Function", () => {
  before(removeE2eUsers);
  after(async () => {
    await removeE2eUsers();
    for (const text of seen) {
      assert.ok(!text.includes(SERVICE_ROLE_KEY), "service key in a response");
      assert.ok(!text.includes(PASSWORD), "old password in a response");
      assert.ok(!text.includes(NEW_PASSWORD), "new password in a response");
    }
  });

  describe("who may call it", () => {
    test("no token: 401", async () => {
      const res = await fn(null, {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 401, res.text);
    });

    test("a malformed token: 401", async () => {
      const res = await fn("not-a-token", {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 401, res.text);
    });

    test("the anon key as bearer: 401", async () => {
      const res = await fn(ANON_KEY, {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.ok([401, 403].includes(res.status), res.text);
    });

    test("an inactive user: 403, the password is unchanged", async () => {
      const u = await makeUser("inactive", "cashier", { active: false });
      const res = await fn(u.token, {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 403, res.text);
      assert.equal((await signIn(u.email, PASSWORD)).status, 200);
      assert.equal((await signIn(u.email, NEW_PASSWORD)).status, 400);
      assert.equal((await auditRows(u.id)).length, 0);
    });

    test("a user without a role: 403", async () => {
      const u = await makeUser("norole", null);
      const res = await fn(u.token, {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 403, res.text);
      assert.equal((await signIn(u.email, PASSWORD)).status, 200);
    });

    test("GET is refused with 405", async () => {
      const u = await makeUser("get", "cashier");
      const res = await fn(u.token, undefined, { method: "GET" });
      assert.equal(res.status, 405, res.text);
    });
  });

  describe("refusals change nothing", () => {
    let u;
    before(async () => {
      u = await makeUser("refusals", "buyer");
    });

    const unchanged = async () => {
      assert.equal((await signIn(u.email, PASSWORD)).status, 200);
      assert.equal((await signIn(u.email, NEW_PASSWORD)).status, 400);
      assert.equal((await auditRows(u.id)).length, 0);
    };

    test("a wrong current password: 400 wrong_password", async () => {
      const res = await fn(u.token, {
        current_password: "not-the-password",
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.code, "wrong_password");
      await unchanged();
    });

    test("a short new password: 400 weak_password, even though the current one is right", async () => {
      const res = await fn(u.token, {
        current_password: PASSWORD,
        new_password: "short",
      });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.code, "weak_password");
      await unchanged();
    });

    test("a missing new password: 400 weak_password", async () => {
      const res = await fn(u.token, { current_password: PASSWORD });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.code, "weak_password");
    });

    test("an empty or missing current password: 400", async () => {
      for (const body of [
        { current_password: "", new_password: NEW_PASSWORD },
        { new_password: NEW_PASSWORD },
        { current_password: 5, new_password: NEW_PASSWORD },
      ]) {
        const res = await fn(u.token, body);
        assert.equal(res.status, 400, res.text);
      }
      await unchanged();
    });

    test("the new password equal to the current one: 400 same_password", async () => {
      const res = await fn(u.token, {
        current_password: PASSWORD,
        new_password: PASSWORD,
      });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.json.code, "same_password");
      await unchanged();
    });

    test("a body that is not an object: 400", async () => {
      for (const raw of ["not json", "[]", "null", '"x"']) {
        const res = await fn(u.token, undefined, { raw });
        assert.equal(res.status, 400, res.text);
      }
      await unchanged();
    });

    test("a user id in the body is ignored: it cannot change another user's password", async () => {
      const other = await makeUser("other", "cashier");
      const res = await fn(u.token, {
        current_password: "wrong-for-u",
        new_password: NEW_PASSWORD,
        id: other.id,
        user_id: other.id,
        email: other.email,
      });
      assert.equal(res.status, 400, res.text);
      assert.equal((await signIn(other.email, PASSWORD)).status, 200);
      assert.equal((await signIn(other.email, NEW_PASSWORD)).status, 400);
    });
  });

  for (const role of ["cashier", "buyer", "admin"]) {
    describe(`a ${role} changes their password`, () => {
      test("success: new password works, old one is refused, audit entry written, other sessions end", async () => {
        const u = await makeUser(`ok-${role}`, role);
        // A second phone of the same user.
        const second = await signIn(u.email, PASSWORD);
        assert.equal(second.status, 200, second.text);

        const res = await fn(u.token, {
          current_password: PASSWORD,
          new_password: NEW_PASSWORD,
        });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.json.changed, true);
        assert.equal(res.json.sessions_ended, true);
        const session = res.json.session;
        assert.equal(typeof session.access_token, "string");
        assert.equal(typeof session.refresh_token, "string");
        assert.equal(typeof session.expires_at, "number");
        assert.ok(!res.text.includes(SERVICE_ROLE_KEY));

        assert.equal((await signIn(u.email, PASSWORD)).status, 400);
        assert.equal((await signIn(u.email, NEW_PASSWORD)).status, 200);

        // Other sessions: neither the old token of this phone nor the second phone can refresh.
        assert.ok(
          [400, 401, 403].includes((await refresh(u.refreshToken)).status),
        );
        assert.ok(
          [400, 401, 403].includes(
            (await refresh(second.json.refresh_token)).status,
          ),
        );
        // This phone's new session stays valid.
        const again = await refresh(session.refresh_token);
        assert.equal(again.status, 200, again.text);

        // The audit entry: actor = target = the user, no password, no e-mail.
        const rows = await auditRows(u.id);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].target_id, u.id);
        assert.equal(rows[0].target_type, "user");
        assert.equal(rows[0].before, null);
        assert.deepEqual(rows[0].after, {});
        const dump = JSON.stringify(rows[0]);
        assert.ok(!dump.includes(NEW_PASSWORD) && !dump.includes(PASSWORD));
        assert.ok(!dump.includes(u.email));
      });
    });
  }

  test("a second change needs the new password as the current one", async () => {
    const u = await makeUser("twice", "cashier");
    const first = await fn(u.token, {
      current_password: PASSWORD,
      new_password: NEW_PASSWORD,
    });
    assert.equal(first.status, 200, first.text);
    const token = first.json.session.access_token;
    const stale = await fn(token, {
      current_password: PASSWORD,
      new_password: "another-password-1",
    });
    assert.equal(stale.status, 400, stale.text);
    assert.equal(stale.json.code, "wrong_password");
    const next = await fn(token, {
      current_password: NEW_PASSWORD,
      new_password: "another-password-1",
    });
    assert.equal(next.status, 200, next.text);
    assert.equal((await auditRows(u.id)).length, 2);
  });

  test("when the audit entry cannot be written, the password is not changed", async () => {
    const u = await makeUser("auditfail", "cashier");
    // A user whose profile is active but that the audit function refuses cannot be built from
    // outside; instead block the table with a trigger through psql when Docker is reachable.
    const container = process.env.DB_CONTAINER ?? "supabase_db_fifostockpos";
    const psql = (sql) =>
      execSync(
        `docker exec -i ${container} psql -U postgres -d postgres -v ON_ERROR_STOP=1`,
        { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
      );
    try {
      psql(`create function public.e2e_pw_fail() returns trigger language plpgsql as
        $$ begin raise exception 'e2e audit failure'; end $$;
        create trigger e2e_pw_fail before insert on public.audit_log
        for each row when (new.action = 'user_password_changed')
        execute function public.e2e_pw_fail();`);
    } catch {
      return; // Docker is not reachable: this case cannot run here.
    }
    try {
      const res = await fn(u.token, {
        current_password: PASSWORD,
        new_password: NEW_PASSWORD,
      });
      assert.equal(res.status, 500, res.text);
      assert.equal((await signIn(u.email, PASSWORD)).status, 200);
      assert.equal((await signIn(u.email, NEW_PASSWORD)).status, 400);
    } finally {
      psql(
        "drop trigger if exists e2e_pw_fail on public.audit_log; drop function if exists public.e2e_pw_fail();",
      );
    }
  });
});
