// Two-session concurrency test for approve_submission (#106), against the local database.
// Node built-ins only. Run with `pnpm test:approve` after `supabase start` and `supabase db reset`.
//
// Two real database sessions (two `docker exec psql` processes) run at the same time, as the
// Admin. Session A calls the function and keeps its transaction open for 2 seconds; session B
// starts 0.7 seconds in and has to wait for A's locks (B must have taken at least 1 second).
// Each scenario runs 20 times, every iteration with a fresh item and fresh submissions:
//   1. the same pending submission approved from both sessions: one batch, one session fails
//      with SQLSTATE 55000, never a deadlock (40P01), a unique violation (23505) or a timeout;
//   2. approve and reject of the same submission: exactly one wins, the loser fails with 55000;
//   3. two submissions of one item with no batch: both succeed, one active, one queued;
//   4. the same, with the item already holding one active batch: two new queued batches.
// Every run uses fresh ids, so it can run twice in a row. The audit log is append-only, so
// its rows stay until `supabase db reset`. It refuses to run unless the database container is
// the local one.
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const ITERATIONS = 20;
const HOLD_SECONDS = 2;
const START_B_AFTER_MS = 700;
const MIN_WAIT_MS = 1000;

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

function failFast(reason) {
  console.error(
    `pnpm test:approve needs the local Supabase stack (${reason}). Start Docker, run \`supabase start\` and \`supabase db reset\`, then try again.`,
  );
  process.exit(1);
}

// Local only, and fast: a missing docker, a stopped Docker or a stopped container ends here.
if (!DB_CONTAINER.startsWith("supabase_db_")) {
  failFast(`${DB_CONTAINER} is not a local supabase_db_ container`);
}
if (/^(tcp|ssh):/i.test(process.env.DOCKER_HOST ?? "")) {
  failFast("DOCKER_HOST points at a remote Docker");
}
try {
  const running = execFileSync(
    "docker",
    ["inspect", "-f", "{{.State.Running}}", DB_CONTAINER],
    { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
  if (running !== "true") failFast(`container ${DB_CONTAINER} is not running`);
} catch {
  failFast(`Docker or container ${DB_CONTAINER} is not reachable`);
}

function sql(text) {
  return execFileSync(
    "docker",
    [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA", "-c", text],
    { encoding: "utf8" },
  ).trim();
}

/** Runs a script in its own session; resolves { out, code, ms } when it ends. */
function session(script) {
  const started = Date.now();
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
    child.on("close", (code) =>
      resolve({ out, code, ms: Date.now() - started }),
    );
    child.stdin.end(script);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN = randomUUID();

function asAdmin(body) {
  return `
\\set VERBOSITY verbose
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
set local role authenticated;
${body}
commit;`;
}

const approve = (sub) => `select public.approve_submission('${sub}', 550);`;
const reject = (sub) =>
  `select public.reject_submission('${sub}', 'e2e reject');`;
const hold = `select pg_sleep(${HOLD_SECONDS});`;

/** A fresh item (optionally with one active batch) and n pending submissions of it. */
function fixture(n, withActive = false) {
  const item = randomUUID();
  const subs = Array.from({ length: n }, () => randomUUID());
  const activeBatch = withActive
    ? `insert into public.inventory_batches (item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
  values ('${item}', 40, 50, 10, 10, 'active', '2026-01-01');`
    : "";
  sql(`
insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values ('${item}', 'E2E approve ${item.slice(0, 8)}', 'tin', 1, 10);
${activeBatch}
insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at)
  values ${subs.map((id) => `('${id}', 'melchior', '${item}', 10, 400, '${ADMIN}', now())`).join(", ")};`);
  return { item, subs };
}

/** A runs first and holds its locks; B starts in the middle of it. */
async function overlap(scriptA, scriptB) {
  const a = session(asAdmin(`${scriptA} ${hold}`));
  await sleep(START_B_AFTER_MS);
  const b = session(asAdmin(scriptB));
  return [await a, await b];
}

function assertWaited(b) {
  assert.ok(
    b.ms >= MIN_WAIT_MS,
    `session B took ${b.ms} ms, so it did not wait for A's locks`,
  );
}

function assertNoLockTrouble(...results) {
  for (const r of results) {
    assert.doesNotMatch(r.out, /40P01|deadlock/i, r.out);
    assert.doesNotMatch(r.out, /23505|duplicate key/i, r.out);
    assert.doesNotMatch(r.out, /57014|timeout|canceling statement/i, r.out);
  }
}

/** Exactly one session succeeded; the other failed with 55000. */
function assertOneWinner(a, b) {
  assertNoLockTrouble(a, b);
  const codes = [a.code, b.code].sort();
  assert.deepEqual(codes, [0, 3], "want one success and one failure");
  const loser = a.code === 0 ? b : a;
  assert.match(loser.out, /55000/);
  assert.match(loser.out, /submission is already (approved|rejected)/);
}

function assertBothSucceeded(a, b) {
  assertNoLockTrouble(a, b);
  assert.equal(a.code, 0, `session A failed:\n${a.out}`);
  assert.equal(b.code, 0, `session B failed:\n${b.out}`);
  assert.doesNotMatch(a.out + b.out, /ERROR/);
}

/** Runs one scenario ITERATIONS times; a failure names the scenario, iteration and both outputs. */
async function repeat(name, body) {
  for (let i = 1; i <= ITERATIONS; i++) {
    const seen = {};
    try {
      await body(i, seen);
    } catch (e) {
      throw new Error(
        `${name}, iteration ${i}/${ITERATIONS}: ${e.message}\n--- session A (code ${seen.a?.code}) ---\n${seen.a?.out}\n--- session B (code ${seen.b?.code}) ---\n${seen.b?.out}`,
        { cause: e },
      );
    }
  }
}

const count = (where) =>
  sql(`select count(*) from public.inventory_batches where ${where}`);

describe("approve_submission with two concurrent sessions", () => {
  test("setup: an active Admin exists", () => {
    sql(`insert into auth.users (id, email) values ('${ADMIN}', 'approve-e2e-${ADMIN.slice(0, 8)}@example.com');
update public.profiles set role = 'admin' where id = '${ADMIN}';`);
  });

  test("scenario 1: the same submission approved twice gives one batch", async () => {
    await repeat("same submission", async (_i, seen) => {
      const { item, subs } = fixture(1);
      const [sub] = subs;
      [seen.a, seen.b] = await overlap(approve(sub), approve(sub));
      assertWaited(seen.b);
      assertOneWinner(seen.a, seen.b);
      assert.equal(count(`source_submission_id = '${sub}'`), "1");
      assert.equal(
        sql(
          `select status from public.purchase_submissions where id = '${sub}'`,
        ),
        "approved",
      );
      // The loser changed nothing.
      assert.equal(
        sql(
          `select cost_price || ',' || selling_price || ',' || quantity_purchased || ',' || quantity_remaining from public.inventory_batches where item_id = '${item}'`,
        ),
        "400,550,10,10",
      );
    });
  });

  test("scenario 1b: approve and reject of one submission, exactly one wins", async () => {
    await repeat("approve versus reject", async (i, seen) => {
      const { item, subs } = fixture(1);
      const [sub] = subs;
      // Alternate who goes first, so both orders are exercised.
      [seen.a, seen.b] =
        i % 2 === 0
          ? await overlap(approve(sub), reject(sub))
          : await overlap(reject(sub), approve(sub));
      assertWaited(seen.b);
      assertOneWinner(seen.a, seen.b);
      const row = sql(
        `select status || '|' || coalesce(rejection_reason, '<null>') from public.purchase_submissions where id = '${sub}'`,
      );
      const batches = count(`item_id = '${item}'`);
      if (row.startsWith("approved")) {
        assert.equal(row, "approved|<null>");
        assert.equal(batches, "1");
      } else {
        assert.equal(row, "rejected|e2e reject");
        assert.equal(batches, "0");
      }
    });
  });

  test("scenario 2a: two submissions of an item with no batch, one active and one queued", async () => {
    await repeat("two submissions, no batch", async (_i, seen) => {
      const { item, subs } = fixture(2);
      [seen.a, seen.b] = await overlap(approve(subs[0]), approve(subs[1]));
      assertWaited(seen.b);
      assertBothSucceeded(seen.a, seen.b);
      assert.equal(count(`item_id = '${item}'`), "2");
      assert.equal(count(`item_id = '${item}' and status = 'active'`), "1");
      assert.equal(count(`item_id = '${item}' and status = 'queued'`), "1");
      assert.equal(
        sql(
          `select count(*) from public.purchase_submissions where item_id = '${item}' and status = 'approved'`,
        ),
        "2",
      );
      // Which session got `active` is not asserted; the order is.
      assert.equal(
        sql(
          `select (select approved_at from public.inventory_batches where item_id = '${item}' and status = 'queued') >= (select approved_at from public.inventory_batches where item_id = '${item}' and status = 'active')`,
        ),
        "t",
      );
      assert.equal(
        sql(
          `select status from public.inventory_batches where item_id = '${item}' order by approved_at asc, id asc limit 1`,
        ),
        "active",
      );
    });
  });

  test("scenario 2b: two submissions of an item with an active batch, two queued", async () => {
    await repeat("two submissions, active batch", async (_i, seen) => {
      const { item, subs } = fixture(2, true);
      const oldBatch = sql(
        `select id from public.inventory_batches where item_id = '${item}'`,
      );
      [seen.a, seen.b] = await overlap(approve(subs[0]), approve(subs[1]));
      assertWaited(seen.b);
      assertBothSucceeded(seen.a, seen.b);
      assert.equal(count(`item_id = '${item}' and status = 'active'`), "1");
      assert.equal(
        sql(
          `select id || ',' || quantity_remaining || ',' || cost_price from public.inventory_batches where item_id = '${item}' and status = 'active'`,
        ),
        `${oldBatch},10,40`,
      );
      assert.equal(count(`item_id = '${item}' and status = 'queued'`), "2");
      assert.equal(
        sql(
          `select count(*) from public.purchase_submissions where item_id = '${item}' and status = 'approved'`,
        ),
        "2",
      );
    });
  });
});
