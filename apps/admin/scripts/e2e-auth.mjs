// Local end-to-end check of the admin dashboard guard (#50), against the real local Supabase
// stack. Node built-ins only. Not part of `pnpm test`.
//
// Needs, in this order: `supabase start`, `supabase db reset`, then `pnpm --filter admin dev`
// (dev, so the cookies are not Secure and the script's cookie jar can send them over http)
// with apps/admin/.env.local copied from .env.example. Then `pnpm --filter admin test:e2e`.
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or from
// `supabase status -o env`. The service key is used by this script only, to create a user and
// to change its profile; it is never given to the app. ADMIN_URL (default
// http://localhost:3000) is where the dev server listens. The script refuses to run unless
// API_URL is localhost, 127.0.0.1 or [::1] on port 54321, and removes what it creates.
//
// The sign-in and sign-out forms are posted the way a browser without JavaScript posts them:
// the hidden fields of the rendered form plus the visible ones, as multipart/form-data.
import { execSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

const ROOT = new URL("../../../", import.meta.url);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function assertLocal(raw, what, port) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${what} is not a URL`);
  }
  if (!LOCAL_HOSTS.has(u.hostname) || (port && u.port !== port))
    throw new Error(
      `Refusing to run: ${what} must be localhost, 127.0.0.1 or [::1]${port ? ` on port ${port}` : ""}`,
    );
  return u.origin;
}

function loadEnv() {
  const wanted = ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY"];
  const env = {};
  for (const key of wanted) env[key] = process.env[key];
  // The URL is checked before anything else is read or sent
  if (env.API_URL) assertLocal(env.API_URL, "API_URL", "54321");
  if (wanted.every((k) => env[k])) return env;
  let out;
  try {
    out = execSync("supabase status -o env", {
      encoding: "utf8",
      stdio: "pipe",
      cwd: ROOT,
    });
  } catch {
    throw new Error(
      "Set API_URL, ANON_KEY and SERVICE_ROLE_KEY, or start the stack with `supabase start`",
    );
  }
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)="?(.*?)"?$/);
    if (m && wanted.includes(m[1]) && !env[m[1]]) env[m[1]] = m[2];
  }
  for (const key of wanted) if (!env[key]) throw new Error(`${key} is missing`);
  assertLocal(env.API_URL, "API_URL", "54321");
  return env;
}

const env = loadEnv();
const API = env.API_URL.replace(/\/+$/, "");
const APP = assertLocal(
  process.env.ADMIN_URL ?? "http://localhost:3000",
  "ADMIN_URL",
);
const anon = { apikey: env.ANON_KEY };
const service = {
  apikey: env.SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SERVICE_ROLE_KEY}`,
};

// ---- the seed accounts come from the README table ----
const readme = readFileSync(new URL("README.md", ROOT), "utf8");
const ACCOUNTS = {};
for (const m of readme.matchAll(
  /^\|\s*(Admin|Buyer|Cashier|Inactive)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm,
)) {
  ACCOUNTS[m[1].toLowerCase()] = { email: m[2], password: m[3] };
}
for (const k of ["admin", "buyer", "cashier", "inactive"])
  assert.ok(ACCOUNTS[k], `README has no ${k} seed account`);

const DASHBOARD = [
  "/approvals",
  "/items",
  "/stock",
  "/flags",
  "/shifts",
  "/reports",
  "/users",
  "/audit",
];
const NAV_MARKERS = ['aria-label="Main"', "Coming soon."];

// ---- Supabase (service key and anon key, from this script only) ----
async function supa(path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}

// ---- the app, with a cookie jar and manual redirects ----
class Jar {
  cookies = new Map();
  attributes = new Map();
  absorb(res) {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const maxAge = attrs.find((a) => /^max-age=/i.test(a));
      if (maxAge && Number(maxAge.split("=")[1]) <= 0) {
        this.cookies.delete(name);
        this.attributes.delete(name);
      } else {
        this.cookies.set(name, value);
        this.attributes.set(
          name,
          attrs.map((a) => a.toLowerCase()),
        );
      }
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  copy() {
    const j = new Jar();
    j.cookies = new Map(this.cookies);
    return j;
  }
}

async function app(jar, path, { method = "GET", body } = {}) {
  const headers = {};
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await fetch(`${APP}${path}`, {
    method,
    headers,
    body,
    redirect: "manual",
  });
  jar.absorb(res);
  return {
    status: res.status,
    location: res.headers.get("location"),
    text: await res.text(),
  };
}

const unescapeHtml = (s) =>
  s
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** The hidden inputs of the form whose markup contains `marker`. */
function hiddenFields(html, marker) {
  const forms = html.split(/<form[\s>]/).slice(1);
  const form = forms.find((f) => f.split("</form>")[0].includes(marker));
  assert.ok(form, `no form containing ${marker}`);
  const fields = [];
  for (const tag of form.split("</form>")[0].matchAll(/<input\b[^>]*>/g)) {
    const attr = (n) => tag[0].match(new RegExp(`\\s${n}="([^"]*)"`))?.[1];
    if (attr("type") !== "hidden") continue;
    fields.push([
      unescapeHtml(attr("name") ?? ""),
      unescapeHtml(attr("value") ?? ""),
    ]);
  }
  return fields;
}

function multipart(fields) {
  const fd = new FormData();
  for (const [k, v] of fields) fd.append(k, v);
  return fd;
}

/** Sign in through the form, like a browser with no JavaScript. */
async function signIn(jar, { email, password }, next) {
  const url = next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in";
  const page = await app(jar, url);
  assert.equal(page.status, 200);
  const fields = hiddenFields(page.text, 'name="password"');
  return app(jar, url, {
    method: "POST",
    body: multipart([...fields, ["email", email], ["password", password]]),
  });
}

async function signOut(jar, fromPath) {
  const page = await app(jar, fromPath);
  assert.equal(page.status, 200);
  const fields = hiddenFields(page.text, "Sign out");
  return app(jar, fromPath, { method: "POST", body: multipart(fields) });
}

function assertNoDashboard(res) {
  for (const marker of NAV_MARKERS)
    assert.ok(!res.text.includes(marker), `body contains ${marker}`);
}

const created = [];
async function createUser(role) {
  const email = `e2e-admin-${randomUUID().slice(0, 8)}@fifostockpos.test`;
  const password = `E2e-${randomUUID()}`;
  const res = await supa("/auth/v1/admin/users", {
    method: "POST",
    headers: service,
    body: { email, password, email_confirm: true },
  });
  assert.equal(res.status, 200, res.text);
  created.push(res.json.id);
  return { id: res.json.id, email, password, role };
}

describe("admin dashboard guard (local stack)", () => {
  let adminId;
  before(async () => {
    const r = await fetch(`${APP}/sign-in`, { redirect: "manual" }).catch(
      () => null,
    );
    assert.ok(
      r && r.status === 200,
      `The dev server does not answer at ${APP}/sign-in. Start it with \`pnpm --filter admin dev\``,
    );
    const grant = await supa("/auth/v1/token?grant_type=password", {
      method: "POST",
      headers: anon,
      body: ACCOUNTS.admin,
    });
    assert.equal(
      grant.status,
      200,
      "seed admin cannot sign in: run `supabase db reset`",
    );
    adminId = grant.json.user.id;
  });

  after(async () => {
    for (const id of created)
      await supa(`/auth/v1/admin/users/${id}`, {
        method: "DELETE",
        headers: service,
      });
  });

  test("signed out: every dashboard URL and / redirect to sign-in with the return-to path", async () => {
    for (const path of [...DASHBOARD, "/"]) {
      const res = await app(new Jar(), path);
      assert.equal(res.status, 307, path);
      assert.equal(
        res.location,
        `/sign-in?next=${encodeURIComponent(path)}`,
        path,
      );
      assertNoDashboard(res);
    }
    const res = await app(new Jar(), "/stock?x=1");
    assert.equal(res.location, "/sign-in?next=%2Fstock%3Fx%3D1");
    assert.equal((await app(new Jar(), "/nope")).status, 307);
    assert.equal((await app(new Jar(), "/admin-only")).status, 307);
  });

  test("the sign-in page needs no session and shows validation errors", async () => {
    const jar = new Jar();
    const page = await app(jar, "/sign-in");
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1>Sign in<\/h1>/);
    const res = await signIn(jar, { email: "", password: "" });
    assert.equal(res.status, 200);
    assert.match(res.text, /Enter your email/);
    assert.match(res.text, /Enter your password/);
    assert.equal(jar.cookies.size, 0);
  });

  test("a wrong password shows one error and sets no cookie", async () => {
    const jar = new Jar();
    const res = await signIn(jar, {
      email: ACCOUNTS.admin.email,
      password: "not-the-password",
    });
    assert.equal(res.status, 200);
    assert.match(res.text, /Wrong email or password/);
    assert.ok(res.text.includes(ACCOUNTS.admin.email), "email is kept");
    assert.ok(!res.text.includes("not-the-password"));
    assert.equal(jar.cookies.size, 0);
  });

  test("the Admin signs in, uses the dashboard and signs out; replayed cookies are refused", async () => {
    const jar = new Jar();
    const res = await signIn(jar, ACCOUNTS.admin);
    assert.equal(res.status, 303);
    assert.equal(res.location, "/approvals");
    for (const name of ["fsp-access", "fsp-refresh"]) {
      assert.ok(jar.cookies.has(name), name);
      const attrs = jar.attributes.get(name);
      assert.ok(attrs.includes("httponly"), `${name} HttpOnly`);
      assert.ok(attrs.includes("samesite=lax"), `${name} SameSite`);
      assert.ok(attrs.includes("max-age=604800"), `${name} Max-Age`);
    }

    const ok = await app(jar, "/approvals");
    assert.equal(ok.status, 200);
    assert.match(ok.text, /<h1>Approvals<\/h1>/);
    assert.match(ok.text, new RegExp(ACCOUNTS.admin.email.replace(".", "\\.")));
    for (const [name, value] of jar.cookies)
      assert.ok(!ok.text.includes(value), `${name} value is in the markup`);
    for (const path of DASHBOARD)
      assert.equal((await app(jar, path)).status, 200, path);
    assert.equal((await app(jar, "/")).location, "/approvals");
    assert.equal((await app(jar, "/sign-in")).location, "/approvals");
    assert.equal((await app(jar, "/admin-only")).location, "/approvals");
    assert.equal((await app(jar, "/nope")).status, 404);

    const replay = jar.copy();
    const out = await signOut(jar, "/approvals");
    assert.equal(out.status, 303);
    assert.equal(out.location, "/sign-in");
    assert.equal(jar.cookies.size, 0);

    const after = await app(replay, "/approvals");
    assert.equal(
      after.status,
      307,
      "replayed cookies must not show the dashboard",
    );
    assert.match(after.location, /^\/sign-in/);
    assertNoDashboard(after);
  });

  test("the return-to path is followed after sign-in", async () => {
    const jar = new Jar();
    const res = await signIn(jar, ACCOUNTS.admin, "/stock?x=1");
    assert.equal(res.location, "/stock?x=1");
    const evil = await signIn(new Jar(), ACCOUNTS.admin, "//evil.example");
    assert.equal(evil.location, "/approvals");
  });

  for (const who of ["cashier", "buyer", "inactive"]) {
    test(`${who}: signs in, but every dashboard URL goes to /admin-only`, async () => {
      const jar = new Jar();
      const res = await signIn(jar, ACCOUNTS[who], "/stock?x=1");
      assert.equal(res.status, 303);
      for (const path of [...DASHBOARD, "/"]) {
        const r = await app(jar, path);
        assert.equal(r.status, 307, path);
        assert.equal(r.location, "/admin-only", path);
        assertNoDashboard(r);
      }
      const page = await app(jar, "/admin-only");
      assert.equal(page.status, 200);
      assert.match(page.text, /This area is for Admins\./);
      assert.ok(!page.text.includes('aria-label="Main"'));
      const out = await signOut(jar, "/admin-only");
      assert.equal(out.location, "/sign-in");
    });
  }

  test("a user with no role is refused", async () => {
    const user = await createUser(null);
    const jar = new Jar();
    await signIn(jar, user);
    for (const path of ["/approvals", "/users", "/"]) {
      const r = await app(jar, path);
      assert.equal(r.location, "/admin-only", path);
    }
  });

  test("an Admin loses access when deactivated and gets it back when reactivated", async () => {
    const user = await createUser("admin");
    const assign = await supa("/rest/v1/rpc/admin_assign_new_user", {
      method: "POST",
      headers: service,
      body: { p_actor: adminId, p_target: user.id, p_role: "admin" },
    });
    assert.equal(assign.status, 200, assign.text);
    const setActive = (active) =>
      supa("/rest/v1/rpc/admin_set_user_active", {
        method: "POST",
        headers: service,
        body: { p_actor: adminId, p_target: user.id, p_active: active },
      });

    const jar = new Jar();
    await signIn(jar, user);
    assert.equal((await app(jar, "/approvals")).status, 200);

    assert.equal((await setActive(false)).status, 200);
    const refused = await app(jar, "/approvals");
    assert.equal(refused.status, 307);
    assert.equal(refused.location, "/admin-only");
    assertNoDashboard(refused);

    assert.equal((await setActive(true)).status, 200);
    assert.equal((await app(jar, "/approvals")).status, 200);
  });
});
