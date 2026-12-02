// Two-session concurrency test for adjust_stock (#173), against the local database.
// Node built-ins only. Run with `pnpm test:adjust` after `supabase start` and `supabase db reset`.
//
// Two real database sessions (two `docker exec psql` processes) run at the same time. The
// adjusting sessions run as a fresh Admin created by this script (jwt claims, then
// `set local role authenticated`), so adjust_stock's Admin check really runs; sales, refunds
// and direct inserts run as the database owner. Session A calls and keeps its transaction open
// for 2 seconds; session B starts 0.7 seconds in and has to wait for A's locks (B must have
// taken at least 1 second). Each scenario runs 20 times with a fresh item, batches and ids:
//   1. -6 and -6 on a batch of 10: exactly one succeeds, the other fails 23514;
//   2. -3 and -3: both succeed, remaining 4, history ordered by created_at;
//   3. +3 and +3 on a batch at 6 of 10: one succeeds, one fails 23514;
//   4. the same adjustment_id and arguments twice: one row, applied once;
//   5. one adjustment_id with -3 and -2: one succeeds, one fails 23505;
//   6. -4 against a sale of 4 of the same item, both orders;
//   7. -10 against approve_submission of 7, both orders;
//   8. +4 on a depleted older batch against a sale of 3 (FIFO across two batches), both orders;
//   9. -4 against a refund of 3, both orders.
// After every iteration item_price_state equals item_prices and every batch is within
// 0..quantity_purchased. Nothing asserts which session won, and timings only have a lower bound.
// Sales, refunds, adjustments, flags and the audit log are append-only, so their rows stay
// until `supabase db reset`. It refuses to run unless the database container is the local one.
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
    `pnpm test:adjust needs the local Supabase stack (${reason}). Start Docker, run \`supabase start\` and \`supabase db reset\`, then try again.`,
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

/** One statement (or several, one transaction); the output of its last one. */
function sql(text) {
  return execFileSync(
    "docker",
    [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA", "-c", text],
    { encoding: "utf8" },
  ).trim();
}

/** A script on stdin; every result row it prints. */
function script(text) {
  return execFileSync("docker", [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA"], {
    encoding: "utf8",
    input: text,
  }).trim();
}

/** Runs a script in its own session; resolves { out, code, ms } when it ends. */
function session(text) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      "docker",
      [...psqlArgs, "-v", "ON_ERROR_STOP=1", "-tA"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    children.add(child);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      children.delete(child);
      resolve({ out, code, ms: Date.now() - started });
    });
    child.stdin.end(text);
  });
}

const children = new Set();
// If the test dies halfway, no psql process is left holding locks.
process.on("exit", () => {
  for (const c of children) c.kill();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN = randomUUID();
const hold = `select pg_sleep(${HOLD_SECONDS});`;

/** A session as the database owner: sales and direct updates. */
const asOwner = (body) => `
\\set VERBOSITY verbose
begin;
${body}
commit;`;

/** A session as the Admin: approve_submission. */
const asAdmin = (body) => `
\\set VERBOSITY verbose
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
set local role authenticated;
${body}
commit;`;

/** A fresh cashier with a fresh open shift. */
function cashierAndShift() {
  const cashier = randomUUID();
  const shift = randomUUID();
  sql(`
insert into auth.users (id, email) values ('${cashier}', 'adjust-e2e-${cashier.slice(0, 8)}@example.com');
update public.profiles set role = 'cashier' where id = '${cashier}';
insert into public.shifts (id, cashier_id, opened_at, opening_float)
  values ('${shift}', '${cashier}', now() - interval '1 hour', 0);`);
  return { cashier, shift };
}

/** A fresh item with the given batches. Each: { cost, price, purchased, remaining, status, approved }. */
function item(...batches) {
  const id = randomUUID();
  const ids = batches.map(() => randomUUID());
  const rows = batches.map(
    (b, i) =>
      `('${ids[i]}', '${id}', ${b.cost}, ${b.price}, ${b.purchased}, ${b.remaining}, '${b.status}', '${b.approved}')`,
  );
  sql(`
insert into public.items (id, name, unit, reorder_threshold, target_stock)
  values ('${id}', 'E2E adjust ${id.slice(0, 8)}', 'tin', 1, 10);
${
  rows.length
    ? `insert into public.inventory_batches (id, item_id, cost_price, selling_price, quantity_purchased, quantity_remaining, status, approved_at)
  values ${rows.join(", ")};`
    : ""
}`);
  return { id, batches: ids };
}

const OLD = {
  cost: 400,
  price: 500,
  purchased: 10,
  remaining: 10,
  status: "active",
  approved: "2026-01-01",
};
const NEXT = {
  cost: 450,
  price: 550,
  purchased: 10,
  remaining: 10,
  status: "queued",
  approved: "2026-01-02",
};

/** SQL for a sale header plus lines, as the owner. lines: [[lineId, itemId, quantity]]. */
function saleHead(sale, fx) {
  return `insert into public.sales (id, cashier_id, shift_id, device_time, payment_method)
  values ('${sale}', '${fx.cashier}', '${fx.shift}', now(), 'cash');`;
}
function saleLine(sale, line, itemId, quantity) {
  return `insert into public.sale_lines (id, sale_id, item_id, quantity, charged_unit_price)
  values ('${line}', '${sale}', '${itemId}', ${quantity}, 500);`;
}
/** One sale of one line: { sql, sale, line }. */
function sell(fx, itemId, quantity) {
  const sale = randomUUID();
  const line = randomUUID();
  return {
    sale,
    line,
    sql: `${saleHead(sale, fx)}\n${saleLine(sale, line, itemId, quantity)}`,
  };
}

const approve = (sub) => `select public.approve_submission('${sub}', 550);`;

/** A runs first and holds its locks; B starts in the middle of it. */
async function overlap(scriptA, scriptB, wrap = asOwner, wrapB = wrap) {
  const a = session(wrap(`${scriptA} ${hold}`));
  await sleep(START_B_AFTER_MS);
  const b = session(wrapB(scriptB));
  return [await a, await b];
}

function assertWaited(b) {
  assert.ok(
    b.ms >= MIN_WAIT_MS,
    `session B took ${b.ms} ms, so it did not wait for A's locks`,
  );
}

function assertNoErrors(a, b) {
  for (const r of [a, b]) {
    assert.doesNotMatch(r.out, /40P01|deadlock/i, r.out);
    assert.doesNotMatch(r.out, /23505|duplicate key/i, r.out);
    assert.equal(r.code, 0, `a session failed:\n${r.out}`);
    assert.doesNotMatch(r.out, /ERROR/, r.out);
  }
}

const q = (text) => sql(text);
const idList = (...ids) => ids.map((i) => `'${i}'`).join(", ");

const allocationSum = (itemId) =>
  q(`select coalesce(sum(a.quantity), 0) from public.sale_line_allocations a
  join public.sale_lines l on l.id = a.sale_line_id where l.item_id = '${itemId}'`);
const shortfalls = (...lines) =>
  q(`select coalesce(string_agg(quantity::text, ',' order by quantity), '') from public.sale_line_shortfalls
  where sale_line_id in (${idList(...lines)})`);
const batchState = (batch) =>
  q(
    `select quantity_remaining || '|' || status from public.inventory_batches where id = '${batch}'`,
  );
const batchCount = (where) =>
  q(`select count(*) from public.inventory_batches where ${where}`);

/** item_price_state (owner) and item_prices (as the Admin: the view needs a signed-in role). */
function priceRows(itemId) {
  const out = script(`
select coalesce((select coalesce(current_price::text, '<null>') || '|' || stock_state
  from public.item_price_state where item_id = '${itemId}'), 'MISSING');
select set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', false);
set role authenticated;
select coalesce((select coalesce(current_price::text, '<null>') || '|' || stock_state
  from public.item_prices where id = '${itemId}'), 'MISSING');
reset role;`)
    .split("\n")
    // Keep the two result rows; drop the set_config row and the SET and RESET tags.
    .filter((l) => l.includes("|") || l === "MISSING");
  return { state: out[0], view: out[1] };
}
function assertPriceState(itemId) {
  const { state, view } = priceRows(itemId);
  assert.notEqual(state, "MISSING", "item_price_state has no row for the item");
  assert.notEqual(view, "MISSING", "item_prices has no row for the item");
  assert.equal(state, view, "item_price_state differs from item_prices");
  return state;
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

const UUID_LINE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/gm;
/** The adjustment id a session returned (a whole output line; the jwt claims line is JSON). */
const returnedId = (r) => (r.code === 0 ? r.out.match(UUID_LINE)?.[0] : null);

/** adjust_stock as the Admin, as a statement for a session. */
const adjust = (batch, change, category, id = null) =>
  `select public.adjust_stock('${batch}', ${change}, '${category}', 'x'${id ? `, '${id}'` : ""});`;

/** An adjustment in a session of its own (fixture setup). */
function adjustNow(batch, change, category) {
  const out = script(asAdmin(adjust(batch, change, category)));
  return out.match(UUID_LINE)?.[0];
}

const adjustmentRows = (batch) =>
  q(
    `select count(*) from public.stock_adjustments where batch_id = '${batch}'`,
  );

/** Exactly one of the two sessions succeeded and the other failed with the SQLSTATE. */
function assertOneFailed(a, b, sqlstate) {
  const failed = [a, b].filter((r) => r.code !== 0);
  assert.equal(failed.length, 1, "want exactly one failed session");
  assert.match(failed[0].out, new RegExp(sqlstate));
  assert.doesNotMatch(failed[0].out, /40P01|deadlock/i);
  const ok = [a, b].find((r) => r.code === 0);
  assert.ok(returnedId(ok), `the other session returned no id:\n${ok.out}`);
  return { ok, failed: failed[0] };
}

/** After every iteration: price state in step, every batch within 0..purchased. */
function assertInvariants(fx) {
  assertPriceState(fx.id);
  assert.equal(
    batchCount(
      `item_id = '${fx.id}' and (quantity_remaining < 0 or quantity_remaining > quantity_purchased)`,
    ),
    "0",
    "a batch is outside 0..quantity_purchased",
  );
}

/** The adjustment first ("adjust": it holds) or second ("other": it waits). */
async function against(order, adjustSql, other, seen) {
  [seen.a, seen.b] =
    order === "adjust"
      ? await overlap(adjustSql, other.sql, asAdmin, other.wrap)
      : await overlap(other.sql, adjustSql, other.wrap, asAdmin);
  assertWaited(seen.b);
  assertNoErrors(seen.a, seen.b);
}

describe("adjust_stock with two concurrent sessions", () => {
  test("setup: an active Admin exists", () => {
    q(`insert into auth.users (id, email) values ('${ADMIN}', 'adjust-e2e-admin-${ADMIN.slice(0, 8)}@example.com');
update public.profiles set role = 'admin' where id = '${ADMIN}';`);
  });

  test("scenario 1: -6 and -6 on a batch of 10, exactly one fails with 23514", async () => {
    await repeat("lost update, one must fail", async (_i, seen) => {
      const fx = item(OLD);
      const [b] = fx.batches;
      [seen.a, seen.b] = await overlap(
        adjust(b, -6, "damaged", randomUUID()),
        adjust(b, -6, "damaged", randomUUID()),
        asAdmin,
      );
      assertWaited(seen.b);
      assertOneFailed(seen.a, seen.b, "23514");
      assert.equal(batchState(b), "4|active");
      assert.equal(adjustmentRows(b), "1");
      assert.equal(
        q(
          `select quantity_change from public.stock_adjustments where batch_id = '${b}'`,
        ),
        "-6",
      );
      assertInvariants(fx);
    });
  });

  test("scenario 2: -3 and -3, both fit", async () => {
    await repeat("lost update, both fit", async (_i, seen) => {
      const fx = item(OLD);
      const [b] = fx.batches;
      [seen.a, seen.b] = await overlap(
        adjust(b, -3, "damaged", randomUUID()),
        adjust(b, -3, "damaged", randomUUID()),
        asAdmin,
      );
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      const idA = returnedId(seen.a);
      const idB = returnedId(seen.b);
      assert.ok(idA && idB && idA !== idB, "want two different ids");
      assert.equal(batchState(b), "4|active");
      assert.equal(adjustmentRows(b), "2");
      // The session that waited (B) wrote its row after the one that held (A).
      assert.equal(
        q(`select (select created_at from public.stock_adjustments where id = '${idB}')
  >= (select created_at from public.stock_adjustments where id = '${idA}')`),
        "t",
        "the waiting session's row is older than the holding session's",
      );
      assertInvariants(fx);
    });
  });

  test("scenario 3: +3 and +3 on a batch at 6 of 10, exactly one fails with 23514", async () => {
    await repeat("upper bound", async (_i, seen) => {
      const fx = item(OLD);
      const [b] = fx.batches;
      adjustNow(b, -4, "damaged");
      [seen.a, seen.b] = await overlap(
        adjust(b, 3, "found", randomUUID()),
        adjust(b, 3, "found", randomUUID()),
        asAdmin,
      );
      assertWaited(seen.b);
      assertOneFailed(seen.a, seen.b, "23514");
      assert.equal(batchState(b), "9|active");
      assert.equal(adjustmentRows(b), "2");
      assertInvariants(fx);
    });
  });

  test("scenario 4: one retry sent twice, applied once", async () => {
    await repeat("one retry sent twice", async (_i, seen) => {
      const fx = item(OLD);
      const [b] = fx.batches;
      const id = randomUUID();
      [seen.a, seen.b] = await overlap(
        adjust(b, -3, "damaged", id),
        adjust(b, -3, "damaged", id),
        asAdmin,
      );
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      assert.equal(returnedId(seen.a), id);
      assert.equal(returnedId(seen.b), id);
      assert.equal(
        q(`select count(*) from public.stock_adjustments where id = '${id}'`),
        "1",
      );
      assert.equal(batchState(b), "7|active");
      assertInvariants(fx);
    });
  });

  test("scenario 5: one id, two different adjustments, one fails with 23505", async () => {
    await repeat("one id, two adjustments", async (_i, seen) => {
      const fx = item(OLD);
      const [b] = fx.batches;
      const id = randomUUID();
      [seen.a, seen.b] = await overlap(
        adjust(b, -3, "damaged", id),
        adjust(b, -2, "damaged", id),
        asAdmin,
      );
      assertWaited(seen.b);
      const { ok } = assertOneFailed(seen.a, seen.b, "23505");
      assert.equal(returnedId(ok), id);
      assert.equal(
        q(`select count(*) from public.stock_adjustments where id = '${id}'`),
        "1",
      );
      const change = Number(
        q(
          `select quantity_change from public.stock_adjustments where id = '${id}'`,
        ),
      );
      assert.ok(change === -3 || change === -2);
      assert.equal(batchState(b), `${10 + change}|active`);
      assertInvariants(fx);
    });
  });

  for (const order of ["adjust", "other"]) {
    const label = order === "adjust" ? "adjustment holds" : "sale holds";
    test(`scenario 6 (${label}): -4 against a sale of 4 of the same item`, async () => {
      await repeat(`adjustment against a sale, ${label}`, async (_i, seen) => {
        const fx = { ...cashierAndShift(), ...item(OLD) };
        const [b] = fx.batches;
        const s = sell(fx, fx.id, 4);
        await against(
          order,
          adjust(b, -4, "damaged"),
          { sql: s.sql, wrap: asOwner },
          seen,
        );
        assert.equal(batchState(b), "2|active");
        assert.equal(
          batchCount(`item_id = '${fx.id}' and status = 'active'`),
          "1",
        );
        assert.equal(allocationSum(fx.id), "4");
        assert.equal(shortfalls(s.line), "");
        assert.equal(adjustmentRows(b), "1");
        assertInvariants(fx);
      });
    });
  }

  for (const order of ["adjust", "other"]) {
    const label = order === "adjust" ? "adjustment holds" : "approval holds";
    test(`scenario 7 (${label}): -10 emptying the batch against approve_submission of 7`, async () => {
      await repeat(
        `adjustment against an approval, ${label}`,
        async (_i, seen) => {
          const fx = item(OLD);
          const [b] = fx.batches;
          const sub = randomUUID();
          q(`insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at)
  values ('${sub}', 'melchior', '${fx.id}', 7, 450, '${ADMIN}', now())`);
          await against(
            order,
            adjust(b, -10, "damaged"),
            { sql: approve(sub), wrap: asAdmin },
            seen,
          );
          assert.equal(batchState(b), "0|depleted");
          assert.equal(
            batchCount(`item_id = '${fx.id}' and status = 'active'`),
            "1",
          );
          assert.equal(
            q(`select quantity_remaining || '|' || cost_price || '|' || selling_price
  from public.inventory_batches where item_id = '${fx.id}' and status = 'active'`),
            "7|450|550",
          );
          assert.equal(adjustmentRows(b), "1");
          assertInvariants(fx);
        },
      );
    });
  }

  for (const order of ["adjust", "other"]) {
    const label = order === "adjust" ? "adjustment holds" : "sale holds";
    test(`scenario 8 (${label}): +4 revives a depleted older batch against a sale of 3`, async () => {
      await repeat(
        `revive older batch against a sale, ${label}`,
        async (_i, seen) => {
          const fx = {
            ...cashierAndShift(),
            ...item(
              { ...OLD, remaining: 0, status: "depleted" },
              { ...NEXT, status: "active" },
            ),
          };
          const [b1, b2] = fx.batches;
          const s = sell(fx, fx.id, 3);
          await against(
            order,
            adjust(b1, 4, "found"),
            { sql: s.sql, wrap: asOwner },
            seen,
          );
          assert.equal(
            batchCount(`item_id = '${fx.id}' and status = 'active'`),
            "1",
          );
          assert.equal(
            q(
              `select id from public.inventory_batches where item_id = '${fx.id}' and status = 'active'`,
            ),
            b1,
            "the active batch is not the oldest batch with stock",
          );
          const [r1, r2] =
            order === "adjust"
              ? ["1|active", "10|queued"]
              : ["4|active", "7|queued"];
          assert.equal(batchState(b1), r1);
          assert.equal(batchState(b2), r2);
          assert.equal(allocationSum(fx.id), "3");
          assert.equal(shortfalls(s.line), "");
          assert.equal(adjustmentRows(b1), "1");
          assertInvariants(fx);
        },
      );
    });
  }

  for (const order of ["adjust", "other"]) {
    const label = order === "adjust" ? "adjustment holds" : "refund holds";
    test(`scenario 9 (${label}): -4 against a refund of 3 of the same item`, async () => {
      await repeat(
        `adjustment against a refund, ${label}`,
        async (_i, seen) => {
          const fx = { ...cashierAndShift(), ...item(OLD) };
          const [b] = fx.batches;
          const l1 = sell(fx, fx.id, 6);
          sql(l1.sql);
          const refund = randomUUID();
          const refundSql = `insert into public.refunds (id, sale_line_id, quantity, reason, refund_method, cashier_id, device_time)
  values ('${refund}', '${l1.line}', 3, 'x', 'cash', '${fx.cashier}', now());`;
          await against(
            order,
            adjust(b, -4, "damaged"),
            { sql: refundSql, wrap: asOwner },
            seen,
          );
          assert.equal(batchState(b), "3|active");
          assert.equal(
            batchCount(`item_id = '${fx.id}' and status = 'active'`),
            "1",
          );
          assert.equal(
            q(
              `select coalesce(sum(quantity), 0) from public.refund_allocations where refund_id = '${refund}'`,
            ),
            "3",
          );
          assert.equal(adjustmentRows(b), "1");
          assertInvariants(fx);
        },
      );
    });
  }
});
