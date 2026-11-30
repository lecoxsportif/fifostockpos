// Two-session concurrency test for sale allocation (#110), against the local database.
// Node built-ins only. Run with `pnpm test:sale` after `supabase start` and `supabase db reset`.
//
// Two real database sessions (two `docker exec psql` processes) run at the same time, as the
// database owner. Session A inserts its sale line and keeps its transaction open for 2 seconds;
// session B starts 0.7 seconds in and has to wait for A's locks (B must have taken at least
// 1 second). Each scenario runs 20 times, every iteration with a fresh item, a fresh cashier
// and a fresh open shift:
//   1.  oversell, one batch of 10: two sales of 6 give allocations 6 and 4 and one shortfall of 2;
//   2.  a sale that spans two batches: two sales of 6 against 10 + 10 units;
//   3a. a sale of exactly the stock while approve_submission runs, the sale first;
//   3b. the same, the approval first;
//   4.  opposite lock order across two items: exactly one session fails with 40P01;
//   5a. two sales from different batches of one item: item_price_state equals item_prices;
//   5b. two direct batch updates (no item lock): item_price_state equals item_prices.
// After scenarios 1, 2 and 3, item_price_state is compared with item_prices too.
// Every run uses fresh ids, so it can run twice in a row. Sales, lines, allocations,
// shortfalls, flags and the audit log are append-only, so their rows stay until
// `supabase db reset`. It refuses to run unless the database container is the local one.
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
    `pnpm test:sale needs the local Supabase stack (${reason}). Start Docker, run \`supabase start\` and \`supabase db reset\`, then try again.`,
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
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) =>
      resolve({ out, code, ms: Date.now() - started }),
    );
    child.stdin.end(text);
  });
}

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
insert into auth.users (id, email) values ('${cashier}', 'sale-e2e-${cashier.slice(0, 8)}@example.com');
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
  values ('${id}', 'E2E sale ${id.slice(0, 8)}', 'tin', 1, 10);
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

/** The item's allocations as 'b1=6,b1=4,b2=2' style text, batch index first, bigger first. */
function allocationsText(fx) {
  return q(`select coalesce(string_agg(
    case ${fx.batches.map((b, i) => `when a.batch_id = '${b}' then 'b${i + 1}'`).join(" ")} end
    || '=' || a.quantity, ',' order by a.batch_id <> '${fx.batches[0]}', a.quantity desc), '')
  from public.sale_line_allocations a join public.sale_lines l on l.id = a.sale_line_id
  where l.item_id = '${fx.id}'`);
}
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

describe("sale allocation with two concurrent sessions", () => {
  test("setup: an active Admin exists", () => {
    q(`insert into auth.users (id, email) values ('${ADMIN}', 'sale-e2e-admin-${ADMIN.slice(0, 8)}@example.com');
update public.profiles set role = 'admin' where id = '${ADMIN}';`);
  });

  test("scenario 1: oversell of one batch, 6 and 4 allocated and a shortfall of 2", async () => {
    await repeat("oversell, one batch", async (_i, seen) => {
      const fx = { ...cashierAndShift(), ...item(OLD) };
      const s1 = sell(fx, fx.id, 6);
      const s2 = sell(fx, fx.id, 6);
      [seen.a, seen.b] = await overlap(s1.sql, s2.sql);
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      assert.equal(allocationSum(fx.id), "10");
      assert.equal(allocationsText(fx), "b1=6,b1=4");
      assert.equal(shortfalls(s1.line, s2.line), "2");
      assert.equal(batchState(fx.batches[0]), "0|depleted");
      assert.equal(
        q(`select count(*) from public.sale_line_allocations a
  join public.sale_lines l on l.id = a.sale_line_id
  where l.item_id = '${fx.id}' and (a.unit_cost <> 400 or a.unit_price_expected <> 500)`),
        "0",
      );
      assert.equal(assertPriceState(fx.id), "<null>|out");
    });
  });

  test("scenario 2: a sale spans two batches with different prices", async () => {
    await repeat("two batches", async (_i, seen) => {
      const fx = { ...cashierAndShift(), ...item(OLD, NEXT) };
      const s1 = sell(fx, fx.id, 6);
      const s2 = sell(fx, fx.id, 6);
      [seen.a, seen.b] = await overlap(s1.sql, s2.sql);
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      assert.equal(allocationSum(fx.id), "12");
      // One allocation of 4 and one of 6 on the first batch, one of 2 on the second.
      assert.equal(allocationsText(fx), "b1=6,b1=4,b2=2");
      assert.equal(batchState(fx.batches[0]), "0|depleted");
      assert.equal(batchState(fx.batches[1]), "8|active");
      assert.equal(shortfalls(s1.line, s2.line), "");
      assert.equal(
        q(`select a.unit_cost || '|' || a.unit_price_expected from public.sale_line_allocations a
  where a.batch_id = '${fx.batches[1]}'`),
        "450|550",
      );
      assert.equal(assertPriceState(fx.id), "550|ok");
    });
  });

  /** Sale of exactly the stock against an approval of 7; first = "sale" or "approve". */
  async function saleAgainstApproval(first, seen) {
    const fx = { ...cashierAndShift(), ...item(OLD) };
    const sub = randomUUID();
    q(`insert into public.purchase_submissions (id, mode, item_id, quantity, unit_cost, buyer_id, captured_at)
  values ('${sub}', 'melchior', '${fx.id}', 7, 450, '${ADMIN}', now())`);
    const s = sell(fx, fx.id, 10);
    [seen.a, seen.b] =
      first === "sale"
        ? await overlap(s.sql, approve(sub), asOwner, asAdmin)
        : await overlap(approve(sub), s.sql, asAdmin, asOwner);
    assertWaited(seen.b);
    assertNoErrors(seen.a, seen.b);
    assert.equal(batchState(fx.batches[0]), "0|depleted");
    assert.equal(batchCount(`item_id = '${fx.id}' and status = 'active'`), "1");
    assert.equal(
      q(`select quantity_remaining || '|' || cost_price || '|' || selling_price
  from public.inventory_batches where item_id = '${fx.id}' and status = 'active'`),
      "7|450|550",
    );
    assert.equal(
      q(
        `select id from public.inventory_batches where item_id = '${fx.id}' and status = 'active'`,
      ) === fx.batches[0],
      false,
      "the active batch is the old one",
    );
    assert.equal(allocationSum(fx.id), "10");
    assert.equal(shortfalls(s.line), "");
    assert.equal(
      batchCount(
        `item_id = '${fx.id}' and approved_at is not null and quantity_remaining > 0`,
      ),
      "1",
    );
    assert.equal(assertPriceState(fx.id), "550|ok");
  }
  test("scenario 3a: a sale of all the stock, then an approval of the same item", async () => {
    await repeat("sale holds, approval waits", (_i, seen) =>
      saleAgainstApproval("sale", seen),
    );
  });
  test("scenario 3b: an approval, then a sale of all the stock of the same item", async () => {
    await repeat("approval holds, sale waits", (_i, seen) =>
      saleAgainstApproval("approve", seen),
    );
  });

  test("scenario 4: opposite lock order across two items, exactly one 40P01", async () => {
    await repeat("deadlock", async (_i, seen) => {
      const fx = cashierAndShift();
      const x = item(OLD);
      const y = item(OLD);
      const saleA = randomUUID();
      const saleB = randomUUID();
      const lines = Array.from({ length: 4 }, () => randomUUID());
      const slow = `select pg_sleep(${HOLD_SECONDS});`;
      // A: X then Y. B: Y then X. Both first lines are in before either second one.
      const a = session(
        asOwner(`${saleHead(saleA, fx)}
${saleLine(saleA, lines[0], x.id, 2)}
${slow}
${saleLine(saleA, lines[1], y.id, 2)}`),
      );
      await sleep(START_B_AFTER_MS);
      const b = session(
        asOwner(`${saleHead(saleB, fx)}
${saleLine(saleB, lines[2], y.id, 2)}
${slow}
${saleLine(saleB, lines[3], x.id, 2)}`),
      );
      [seen.a, seen.b] = [await a, await b];
      const failed = [seen.a, seen.b].filter((r) => r.code !== 0);
      assert.equal(
        failed.length,
        1,
        "want exactly one failed session, the deadlock did not happen as expected",
      );
      assert.match(failed[0].out, /40P01/);
      assert.match(failed[0].out, /deadlock detected/);
      const okA = seen.a.code === 0;
      const [okSale, okLines, badSale, badLines] = okA
        ? [saleA, [lines[0], lines[1]], saleB, [lines[2], lines[3]]]
        : [saleB, [lines[2], lines[3]], saleA, [lines[0], lines[1]]];
      // Nothing is left of the failed session's transaction.
      assert.equal(
        q(`select count(*) from public.sales where id = '${badSale}'`),
        "0",
      );
      assert.equal(
        q(
          `select count(*) from public.sale_lines where id in (${idList(...badLines)})`,
        ),
        "0",
      );
      assert.equal(
        q(
          `select count(*) from public.sale_line_allocations where sale_line_id in (${idList(...badLines)})`,
        ),
        "0",
      );
      assert.equal(
        q(
          `select count(*) from public.sale_line_shortfalls where sale_line_id in (${idList(...badLines)})`,
        ),
        "0",
      );
      // The other one committed whole: 2 of X and 2 of Y.
      assert.equal(
        q(`select count(*) from public.sales where id = '${okSale}'`),
        "1",
      );
      assert.equal(
        q(
          `select count(*) from public.sale_line_allocations where sale_line_id in (${idList(...okLines)})`,
        ),
        "2",
      );
      for (const it of [x, y]) {
        assert.equal(
          q(`select coalesce(sum(a.quantity), 0) from public.sale_line_allocations a
  join public.sale_lines l on l.id = a.sale_line_id
  where l.id in (${idList(...okLines)}) and l.item_id = '${it.id}'`),
          "2",
        );
        assert.equal(batchState(it.batches[0]), "8|active");
        assert.equal(
          batchCount(`item_id = '${it.id}' and status = 'active'`),
          "1",
        );
      }
    });
  });

  test("scenario 5a: sales from different batches of one item keep item_price_state in step", async () => {
    await repeat("two sales, two batches", async (i, seen) => {
      const fx = { ...cashierAndShift(), ...item(OLD, NEXT) };
      const big = sell(fx, fx.id, 10);
      const small = sell(fx, fx.id, 6);
      // Alternate who goes first, so both orders are exercised.
      [seen.a, seen.b] =
        i % 2 === 0
          ? await overlap(big.sql, small.sql)
          : await overlap(small.sql, big.sql);
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      assert.equal(allocationSum(fx.id), "16");
      assert.equal(shortfalls(big.line, small.line), "");
      // The oldest batch is gone, so the price is the second batch's, with 4 left.
      assert.equal(batchState(fx.batches[0]), "0|depleted");
      assert.equal(batchState(fx.batches[1]), "4|active");
      assert.equal(assertPriceState(fx.id), "550|ok");
    });
  });

  test("scenario 5b: two direct batch updates without the item lock keep item_price_state in step", async () => {
    await repeat("direct updates", async (i, seen) => {
      const fx = item(OLD, NEXT);
      const deplete = `update public.inventory_batches set quantity_remaining = 0, status = 'depleted' where id = '${fx.batches[0]}';`;
      const reprice = `update public.inventory_batches set selling_price = 600 where id = '${fx.batches[1]}';`;
      // Both touch the state row last; whoever comes second waits for it. Alternate the order.
      [seen.a, seen.b] =
        i % 2 === 0
          ? await overlap(deplete, reprice)
          : await overlap(reprice, deplete);
      assertWaited(seen.b);
      assertNoErrors(seen.a, seen.b);
      assert.equal(assertPriceState(fx.id), "600|ok");
    });
  });
});
