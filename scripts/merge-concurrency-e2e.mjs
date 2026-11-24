// Two-session test for admin_merge_items (#58), against the local database. Node built-ins only.
// Run with `pnpm test:merge` after `supabase start` and `supabase db reset`.
//
// Two real database sessions (two `docker exec psql` processes) run at the same time, as the
// Admin. Session A holds its transaction open for a few seconds; session B starts in the
// middle of it and has to wait for A's locks. Both orders are tried:
//   1. a merge of D into S runs while an approval of a pending submission of D waits;
//   2. an approval of a pending submission of D runs while a merge of D into S waits.
// Expected both times (literals written here): no deadlock or other error in either session,
// the new batch ends on S, D has no batch and no submission left, and the quantities add up.
// Every run uses fresh ids, so it can run twice in a row. The audit log is append-only, so the
// rows stay until `supabase db reset`. It refuses to run unless the database container is the
// local one.
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const config = readFileSync(
  new URL("../supabase/config.toml", import.meta.url),
  "utf8",
);
const projectId = config.match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
const DB_CONTAINER =
  process.env.DB_CONTAINER ?? `supabase_db_${projectId ?? "fifostockpos"}`;
const psqlArgs = [
  "exec",
  "-i",
  DB_CONTAINER,
  "psql",
  "-U",
  "postgres",
  "-d",
  "postgres",
];

function sql(text) {
  return execFileSync(
    "docker",
    [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA", "-c", text],
    {
      encoding: "utf8",
    },
  ).trim();
}

/** Runs a script in its own session; resolves { out, code } when it ends. */
function session(script) {
  return new Promise((resolve) => {
    const child = spawn(
      "docker",
      [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA"],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ out, code }));
    child.stdin.end(script);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN = randomUUID();

function asAdmin(body) {
  return `
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
set local role authenticated;
${body}
commit;`;
}

/** A fresh pair of items, a batch on each and a pending submission of D. */
function fixture() {
  const s = randomUUID();
  const d = randomUUID();
  const sub = randomUUID();
  sql(`
insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values ('${s}', 'E2E survivor ${s.slice(0, 8)}', 'tin', 1, 10), ('${d}', 'E2E duplicate ${d.slice(0, 8)}', 'tin', 1, 10);
insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
  values ('${s}', 40, 50, 10, 10, 'active', '2026-01-01'), ('${d}', 45, 55, 5, 5, 'active', '2026-02-01');
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at)
  values ('${sub}', 'melchior', '${d}', 7, 42, '${ADMIN}', now());`);
  return { s, d, sub };
}

function check({ s, d, sub }, a, b) {
  for (const r of [a, b]) {
    assert.equal(r.code, 0, `a session failed:\n${r.out}`);
    assert.doesNotMatch(r.out, /deadlock|ERROR/i, r.out);
  }
  assert.equal(
    sql(`select count(*) from public.inventory_batches where item_id = '${d}'`),
    "0",
  );
  assert.equal(
    sql(
      `select count(*) from public.purchase_submissions where item_id = '${d}'`,
    ),
    "0",
  );
  // 10 + 5 + the approved 7
  assert.equal(
    sql(
      `select sum(quantity_remaining) from public.inventory_batches where item_id = '${s}'`,
    ),
    "22",
  );
  assert.equal(
    sql(
      `select item_id from public.inventory_batches where source_submission_id = '${sub}'`,
    ),
    s,
  );
  assert.equal(
    sql(`select status from public.purchase_submissions where id = '${sub}'`),
    "approved",
  );
  assert.equal(
    sql(
      `select count(*) from public.inventory_batches where item_id = '${s}' and status = 'active'`,
    ),
    "1",
  );
  assert.equal(
    sql(`select merged_into from public.items where id = '${d}'`),
    s,
  );
  assert.equal(
    sql(
      `select count(*) from public.audit_log where action = 'items_merged' and target_id = '${s}'`,
    ),
    "1",
  );
}

describe("admin_merge_items with a concurrent approve_submission", () => {
  test("setup: an active Admin exists", () => {
    sql(`insert into auth.users (id, email) values ('${ADMIN}', 'merge-e2e-${ADMIN.slice(0, 8)}@example.com');
update public.profiles set role = 'admin' where id = '${ADMIN}';`);
  });

  test("an approval waits while the merge holds the items", async () => {
    const f = fixture();
    const merge = session(
      asAdmin(
        `select public.admin_merge_items('${f.s}', '${f.d}'); select pg_sleep(3);`,
      ),
    );
    await sleep(1200);
    const approve = session(
      asAdmin(`select public.approve_submission('${f.sub}', 150);`),
    );
    check(f, await merge, await approve);
  });

  test("a merge waits while an approval holds the item", async () => {
    const f = fixture();
    const approve = session(
      asAdmin(
        `select public.approve_submission('${f.sub}', 150); select pg_sleep(3);`,
      ),
    );
    await sleep(1200);
    const merge = session(
      asAdmin(`select public.admin_merge_items('${f.s}', '${f.d}');`),
    );
    check(f, await approve, await merge);
  });
});
