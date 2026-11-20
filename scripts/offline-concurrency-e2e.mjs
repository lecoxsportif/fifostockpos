// End-to-end offline concurrency test (#46), against the local Supabase stack. Node built-ins only.
// Run with `pnpm test:offline` after `supabase start` and `supabase db reset`. No PowerSync
// Service and no function server are needed.
//
// Two cashiers sell the same item offline (each till builds its records, with client UUIDs and
// device_time, and sends nothing). The records are uploaded later exactly as the phone does it
// (apps/mobile/src/db/connector.ts): with the cashier's own token,
// `POST /rest/v1/sales?on_conflict=id` then `POST /rest/v1/sale_lines?on_conflict=id`,
// `Prefer: resolution=ignore-duplicates,return=minimal`, only the columns the connector sends.
// Shifts are a plain insert, as in the connector.
//
// API_URL, ANON_KEY and SERVICE_ROLE_KEY come from the environment or, if unset, from
// `supabase status -o env`. The script refuses to run unless API_URL is local.
// Every scenario uses a fresh item with a unique barcode, so the script can run twice in a row
// without a reset. Sales, lines, allocations, shortfalls and flags are append-only, so the
// rows it creates stay until `supabase db reset`. It never changes seed users, items or stock.
//
// Expected numbers are literals written here (hand-computed), not read back from the tables.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, test } from "node:test";

const UP_HINT =
  "Run `supabase start` and `supabase db reset`, then run `pnpm test:offline` again.";

function fail(message) {
  console.error(`offline-concurrency-e2e: ${message} ${UP_HINT}`);
  process.exit(1);
}

// ---- environment, and the local-only guard (before any request) ----
const config = readFileSync(
  new URL("../supabase/config.toml", import.meta.url),
  "utf8",
);
const API_PORT =
  config.match(/^\[api\][^[]*?^port\s*=\s*(\d+)/ms)?.[1] ?? "54321";

/** True when something answers the Auth health endpoint within 4 seconds. */
async function answers(url, key) {
  try {
    const res = await fetch(`${url}/auth/v1/health`, {
      headers: key ? { apikey: key } : {},
      signal: AbortSignal.timeout(4000),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

// With the stack stopped, fail at once instead of waiting for `supabase status`.
if (!process.env.API_URL && !(await answers(`http://127.0.0.1:${API_PORT}`)))
  fail(`http://127.0.0.1:${API_PORT} does not answer.`);
function loadEnv() {
  const wanted = ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY"];
  const env = {};
  for (const key of wanted) env[key] = process.env[key];
  if (wanted.every((key) => env[key])) return env;
  const run = (cmd) =>
    execSync(cmd, {
      encoding: "utf8",
      shell: true,
      stdio: "pipe",
      timeout: 8000,
    });
  let out;
  try {
    out = run("supabase status -o env");
  } catch {
    try {
      out = run("npx --no-install supabase status -o env");
    } catch {
      fail("the local Supabase stack does not answer `supabase status`.");
    }
  }
  for (const line of out.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_0-9]+)="?(.*?)"?$/);
    if (match && wanted.includes(match[1])) env[match[1]] ??= match[2];
  }
  for (const key of wanted)
    if (!env[key]) fail(`${key} is not set and not in supabase status.`);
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

const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = loadEnv();
if (!isLocal(API_URL, API_PORT)) {
  console.error(
    `offline-concurrency-e2e refuses to run: API_URL ${API_URL} (port ${API_PORT}) must be local ` +
      "(hostname localhost, 127.0.0.1 or [::1])",
  );
  process.exit(1);
}

if (!(await answers(API_URL, ANON_KEY))) fail(`${API_URL} does not answer.`);

const service = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
};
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
  return { status: res.status, text, json, code: json?.code };
}

const post = (path, headers, payload) =>
  call(path, {
    method: "POST",
    headers: { ...headers, ...JSON_TYPE },
    body: JSON.stringify(payload),
  });

async function signIn(email, password) {
  const res = await post(
    "/auth/v1/token?grant_type=password",
    { apikey: ANON_KEY },
    { email, password },
  );
  assert.equal(res.status, 200, `sign-in of ${email}: ${res.text}`);
  return res.json.access_token;
}

// The seed Admin and seed Buyer (supabase/seed.sql). Only read: the Admin approves the
// submissions and reads the report; the Buyer id is the buyer_id of the submissions.
const ADMIN = {
  email: "admin@fifostockpos.test",
  password: "Dev-Admin-Pass-01",
};
const SEED_BUYER_ID = "5eed0000-0000-4000-8000-000000000002";
const PASSWORD = "e2e-offline-password-123456";
const stamp = randomUUID().slice(0, 8);
let adminToken;
let tills; // { A: {id, token, shiftId}, B: {...} }

/** Admin read over REST. */
async function rest(query) {
  const res = await call(`/rest/v1/${query}`, {
    headers: bearer(adminToken),
  });
  assert.equal(res.status, 200, `GET ${query}: ${res.text}`);
  return res.json;
}

/** Money and quantities must come back as exact integers (JSON numbers, not strings). */
function int(value, label) {
  assert.equal(typeof value, "number", `${label}: not a number: ${value}`);
  assert.ok(Number.isInteger(value), `${label}: not an integer: ${value}`);
  return value;
}

const sum = (rows, f) => rows.reduce((total, row) => total + f(row), 0);

// ---- setup: users, shifts, items, batches ----
async function createCashier(label) {
  const created = await post("/auth/v1/admin/users", service, {
    email: `e2e-offline-${label}-${stamp}@fifostockpos.test`,
    password: PASSWORD,
    email_confirm: true,
  });
  assert.equal(created.status, 200, `create cashier ${label}: ${created.text}`);
  const id = created.json.id;
  // The profile row is made by a trigger with a null role; the service key gives the role.
  const role = await call(`/rest/v1/profiles?id=eq.${id}`, {
    method: "PATCH",
    headers: { ...service, ...JSON_TYPE, Prefer: "return=minimal" },
    body: JSON.stringify({ role: "cashier" }),
  });
  assert.equal(role.status, 204, `give cashier ${label} a role: ${role.text}`);
  const token = await signIn(created.json.email, PASSWORD);
  const shiftId = randomUUID();
  // Like the connector: a plain insert, only id, opened_at, opening_float.
  const shift = await post(
    "/rest/v1/shifts",
    { ...bearer(token), Prefer: "return=minimal" },
    {
      id: shiftId,
      opened_at: new Date().toISOString(),
      opening_float: 0,
    },
  );
  assert.equal(
    shift.status,
    201,
    `open shift of cashier ${label}: ${shift.text}`,
  );
  return { id, token, shiftId };
}

/** A fresh item and its batches, created like production: submissions approved by the Admin. */
async function setupItem(label, batches) {
  const itemId = randomUUID();
  const item = await post(
    "/rest/v1/items",
    { ...service, Prefer: "return=minimal" },
    {
      id: itemId,
      name: `e2e offline ${label} ${stamp}`,
      barcode: `e2e-offline-${randomUUID()}`,
      unit: "each",
    },
  );
  assert.equal(item.status, 201, `${label}: create item: ${item.text}`);
  const statuses = [];
  for (const b of batches) {
    const submissionId = randomUUID();
    const sub = await post(
      "/rest/v1/purchase_submissions",
      { ...service, Prefer: "return=minimal" },
      {
        id: submissionId,
        mode: "melchior",
        item_id: itemId,
        quantity: b.quantity,
        unit_cost: b.cost,
        buyer_id: SEED_BUYER_ID,
        captured_at: new Date().toISOString(),
      },
    );
    assert.equal(sub.status, 201, `${label}: create submission: ${sub.text}`);
    const approved = await post(
      "/rest/v1/rpc/approve_submission",
      bearer(adminToken),
      {
        submission_id: submissionId,
        selling_price: b.price,
      },
    );
    assert.equal(
      approved.status,
      200,
      `${label}: approve submission: ${approved.text}`,
    );
    statuses.push(approved.json);
  }
  const rows = await rest(
    `inventory_batches?item_id=eq.${itemId}&select=*&order=approved_at,id`,
  );
  assert.equal(rows.length, batches.length, `${label}: batch count`);
  assert.deepEqual(
    rows.map((r) => [
      int(r.quantity_remaining, `${label}: setup remaining`),
      int(r.cost_price, `${label}: setup cost`),
      int(r.selling_price, `${label}: setup price`),
      r.status,
    ]),
    batches.map((b, i) => [
      b.quantity,
      b.cost,
      b.price,
      i === 0 ? "active" : "queued",
    ]),
    `${label}: batches as set up (batch 1 active, batch 2 queued)`,
  );
  return { itemId, batchIds: rows.map((r) => r.id) };
}

const BATCH_1 = { quantity: 10, cost: 400, price: 500 };
const BATCH_2 = { quantity: 8, cost: 450, price: 550 };

// ---- offline: the till builds its records and sends nothing ----
function buildSale(till, itemId, deviceTime) {
  return {
    sale: {
      id: randomUUID(),
      cashier_id: till.id,
      shift_id: till.shiftId,
      device_time: deviceTime,
      payment_method: "cash",
    },
    line: {
      id: randomUUID(),
      item_id: itemId,
      quantity: 7,
      charged_unit_price: 500,
    },
  };
}

// ---- upload: as apps/mobile/src/db/connector.ts sends it ----
const UPLOAD_PREFER = "resolution=ignore-duplicates,return=minimal";
const upload = (till, table, body) =>
  call(`/rest/v1/${table}?on_conflict=id`, {
    method: "POST",
    headers: {
      ...bearer(till.token),
      ...JSON_TYPE,
      Prefer: UPLOAD_PREFER,
    },
    body: JSON.stringify(body),
  });

/** One till uploads its own sale, then its own line. Returns the two statuses. */
async function uploadSale(till, rec, tag) {
  const sale = await upload(till, "sales", rec.sale);
  assert.equal(sale.status, 201, `${tag}: sale upload: ${sale.text}`);
  const line = await upload(till, "sale_lines", {
    ...rec.line,
    sale_id: rec.sale.id,
  });
  assert.equal(line.status, 201, `${tag}: line upload: ${line.text}`);
}

// ---- reading the result as Admin ----
async function readState(itemId) {
  const lines = await rest(`sale_lines?item_id=eq.${itemId}&select=*&order=id`);
  const lineIds = lines.map((l) => l.id).join(",");
  const saleIds = lines.map((l) => l.sale_id).join(",");
  return {
    batches: await rest(
      `inventory_batches?item_id=eq.${itemId}&select=*&order=approved_at,id`,
    ),
    sales: await rest(`sales?id=in.(${saleIds})&select=*&order=id`),
    lines,
    allocations: await rest(
      `sale_line_allocations?sale_line_id=in.(${lineIds})&select=*&order=id`,
    ),
    shortfalls: await rest(
      `sale_line_shortfalls?sale_line_id=in.(${lineIds})&select=*&order=sale_line_id`,
    ),
    flags: await rest(
      `flags?reference_type=eq.sale_line&reference_id=in.(${lineIds})&select=*&order=id`,
    ),
  };
}

async function reportRow(itemId, deviceTime, tag) {
  const date = deviceTime.slice(0, 10);
  const res = await post(
    "/rest/v1/rpc/admin_profit_report_items",
    bearer(adminToken),
    {
      start_date: date,
      end_date: date,
    },
  );
  assert.equal(res.status, 200, `${tag}: report: ${res.text}`);
  const rows = res.json.filter((r) => r.item_id === itemId);
  assert.equal(rows.length, 1, `${tag}: report rows for the item`);
  const r = rows[0];
  return {
    quantity_sold: int(r.quantity_sold, `${tag}: report quantity_sold`),
    revenue: int(r.revenue, `${tag}: report revenue`),
    cogs: int(r.cogs, `${tag}: report cogs`),
    gross_profit: int(r.gross_profit, `${tag}: report gross_profit`),
    oversold_units: int(r.oversold_units, `${tag}: report oversold_units`),
  };
}

const allocsOf = (state, lineId, tag) =>
  state.allocations
    .filter((a) => a.sale_line_id === lineId)
    .sort(
      (a, b) =>
        state.batches.findIndex((x) => x.id === a.batch_id) -
        state.batches.findIndex((x) => x.id === b.batch_id),
    )
    .map((a) => ({
      batch: state.batches.findIndex((x) => x.id === a.batch_id) + 1,
      quantity: int(a.quantity, `${tag}: allocation quantity`),
      unit_cost: int(a.unit_cost, `${tag}: allocation unit_cost`),
      unit_price_expected: int(
        a.unit_price_expected,
        `${tag}: allocation unit_price_expected`,
      ),
    }));

const cogsOf = (state, lineId, tag) => {
  const rows = state.allocations.filter((a) => a.sale_line_id === lineId);
  return sum(rows, (a) => int(a.quantity, tag) * int(a.unit_cost, tag));
};

const FIRST_ALLOCS = [
  { batch: 1, quantity: 7, unit_cost: 400, unit_price_expected: 500 },
];
const SECOND_ALLOCS = [
  { batch: 1, quantity: 3, unit_cost: 400, unit_price_expected: 500 },
  { batch: 2, quantity: 4, unit_cost: 450, unit_price_expected: 550 },
];

/**
 * The two-batch FIFO outcome, in any order. `first` is the line of the till whose upload
 * was processed first, `second` the other one. Literals only.
 */
async function assertTwoBatchOutcome(
  tag,
  itemId,
  state,
  first,
  second,
  deviceTime,
) {
  const [b1, b2] = state.batches;
  assert.equal(state.batches.length, 2, `${tag}: batch count`);
  assert.equal(
    int(b1.quantity_remaining, `${tag}: batch 1 remaining`),
    0,
    `${tag}: batch 1 remaining`,
  );
  assert.equal(b1.status, "depleted", `${tag}: batch 1 status`);
  assert.equal(
    int(b2.quantity_remaining, `${tag}: batch 2 remaining`),
    4,
    `${tag}: batch 2 remaining`,
  );
  assert.equal(b2.status, "active", `${tag}: batch 2 status`);
  for (const [i, b] of state.batches.entries())
    assert.ok(
      b.quantity_remaining >= 0,
      `${tag}: batch ${i + 1} is not negative`,
    );

  assert.equal(
    sum(state.allocations, (a) =>
      int(a.quantity, `${tag}: allocation quantity`),
    ),
    14,
    `${tag}: allocations of the item sum`,
  );
  for (const l of [first, second])
    assert.equal(
      sum(
        state.allocations.filter((a) => a.sale_line_id === l.id),
        (a) => a.quantity,
      ),
      7,
      `${tag}: allocations of one line sum`,
    );
  assert.equal(state.shortfalls.length, 0, `${tag}: shortfall rows`);

  assert.deepEqual(
    allocsOf(state, first.id, tag),
    FIRST_ALLOCS,
    `${tag}: first uploader allocations`,
  );
  assert.deepEqual(
    allocsOf(state, second.id, tag),
    SECOND_ALLOCS,
    `${tag}: second uploader allocations`,
  );

  // COGS: 7 x 400 = 2800 for the first, 3 x 400 + 4 x 450 = 3000 for the second, 5800 in all.
  assert.equal(
    cogsOf(state, first.id, tag),
    2800,
    `${tag}: first uploader COGS`,
  );
  assert.equal(
    cogsOf(state, second.id, tag),
    3000,
    `${tag}: second uploader COGS`,
  );
  assert.equal(
    cogsOf(state, first.id, tag) + cogsOf(state, second.id, tag),
    5800,
    `${tag}: total COGS`,
  );

  // Flags: one price_variance, on the second line only, and no oversell.
  assert.equal(state.flags.length, 1, `${tag}: number of flags`);
  const flag = state.flags[0];
  assert.equal(flag.type, "price_variance", `${tag}: flag type`);
  assert.equal(
    flag.reference_id,
    second.id,
    `${tag}: flag is on the second uploader's line`,
  );
  assert.equal(flag.status, "open", `${tag}: flag status`);
  assert.deepEqual(
    flag.details,
    {
      charged_unit_price: 500,
      allocations: [{ batch_id: b2.id, quantity: 4, unit_price_expected: 550 }],
    },
    `${tag}: flag details`,
  );

  assert.deepEqual(
    await reportRow(itemId, deviceTime, tag),
    {
      quantity_sold: 14,
      revenue: 7000,
      cogs: 5800,
      gross_profit: 1200,
      oversold_units: 0,
    },
    `${tag}: profit report row`,
  );
}

const lineOf = (state, rec) => state.lines.find((l) => l.id === rec.line.id);

before(async () => {
  try {
    adminToken = await signIn(ADMIN.email, ADMIN.password);
  } catch {
    fail("the seed Admin cannot sign in.");
  }
  tills = { A: await createCashier("a"), B: await createCashier("b") };
});

// Scenario 1 and 2 results kept for scenario 5.
let first;

describe("scenarios 1 and 2: sequential uploads, either order", () => {
  for (const order of ["A", "B"]) {
    const tag = `till-${order}-first`;
    test(tag, async () => {
      const { itemId } = await setupItem(tag, [BATCH_1, BATCH_2]);
      const deviceTime = new Date().toISOString();
      // Offline: both tills build their records first; nothing is sent.
      const rec = {
        A: buildSale(tills.A, itemId, deviceTime),
        B: buildSale(tills.B, itemId, deviceTime),
      };
      // Later: they upload one after the other.
      const other = order === "A" ? "B" : "A";
      await uploadSale(tills[order], rec[order], `${tag}: till ${order}`);
      await uploadSale(tills[other], rec[other], `${tag}: till ${other}`);

      const state = await readState(itemId);
      assert.equal(state.sales.length, 2, `${tag}: sales`);
      assert.equal(state.lines.length, 2, `${tag}: sale lines`);
      await assertTwoBatchOutcome(
        tag,
        itemId,
        state,
        lineOf(state, rec[order]),
        lineOf(state, rec[other]),
        deviceTime,
      );
      if (order === "A") first = { itemId, rec, state, deviceTime };
    });
  }
});

describe("scenario 3: both tills upload at the same moment", () => {
  for (let n = 1; n <= 10; n++) {
    const tag = `parallel #${n}`;
    test(tag, async () => {
      const { itemId } = await setupItem(tag, [BATCH_1, BATCH_2]);
      const deviceTime = new Date().toISOString();
      const a = buildSale(tills.A, itemId, deviceTime);
      const b = buildSale(tills.B, itemId, deviceTime);
      // Each till sends its own sale then its own line, the two tills in parallel.
      await Promise.all([
        uploadSale(tills.A, a, `${tag}: till A`),
        uploadSale(tills.B, b, `${tag}: till B`),
      ]);

      const state = await readState(itemId);
      assert.equal(state.sales.length, 2, `${tag}: sales`);
      assert.equal(state.lines.length, 2, `${tag}: sale lines`);
      // Which till paid 3000 is not asserted, but exactly one paid 2800 and one 3000.
      const la = lineOf(state, a);
      const lb = lineOf(state, b);
      const cogs = [
        cogsOf(state, la.id, tag),
        cogsOf(state, lb.id, tag),
      ].sort();
      assert.deepEqual(cogs, [2800, 3000], `${tag}: the two lines' COGS`);
      const [fst, snd] =
        cogsOf(state, la.id, tag) === 2800 ? [la, lb] : [lb, la];
      await assertTwoBatchOutcome(tag, itemId, state, fst, snd, deviceTime);
    });
  }
});

describe("scenario 4: oversell", () => {
  test("till B oversells by 4", async () => {
    const tag = "oversell";
    const { itemId } = await setupItem(tag, [BATCH_1]);
    const deviceTime = new Date().toISOString();
    const a = buildSale(tills.A, itemId, deviceTime);
    const b = buildSale(tills.B, itemId, deviceTime);
    // Both uploads are accepted (201): an oversold sale is never rejected.
    await uploadSale(tills.A, a, `${tag}: till A`);
    await uploadSale(tills.B, b, `${tag}: till B`);

    const state = await readState(itemId);
    const [b1] = state.batches;
    assert.equal(state.batches.length, 1, `${tag}: batch count`);
    assert.equal(
      int(b1.quantity_remaining, `${tag}: batch 1 remaining`),
      0,
      `${tag}: batch 1 remaining`,
    );
    assert.equal(b1.status, "depleted", `${tag}: batch 1 status`);
    const la = lineOf(state, a);
    const lb = lineOf(state, b);
    assert.deepEqual(
      allocsOf(state, la.id, tag),
      [{ batch: 1, quantity: 7, unit_cost: 400, unit_price_expected: 500 }],
      `${tag}: till A fully allocated`,
    );
    assert.deepEqual(
      allocsOf(state, lb.id, tag),
      [{ batch: 1, quantity: 3, unit_cost: 400, unit_price_expected: 500 }],
      `${tag}: till B allocated 3 from batch 1`,
    );
    assert.equal(state.shortfalls.length, 1, `${tag}: shortfall rows`);
    assert.equal(
      state.shortfalls[0].sale_line_id,
      lb.id,
      `${tag}: shortfall is on till B's line`,
    );
    assert.equal(
      int(state.shortfalls[0].quantity, `${tag}: shortfall quantity`),
      4,
      `${tag}: shortfall quantity`,
    );

    assert.equal(
      state.flags.length,
      1,
      `${tag}: number of flags (no price_variance)`,
    );
    const flag = state.flags[0];
    assert.equal(flag.type, "oversell", `${tag}: flag type`);
    assert.equal(
      flag.reference_id,
      lb.id,
      `${tag}: oversell flag is on till B's line`,
    );
    assert.equal(flag.status, "open", `${tag}: flag status`);
    assert.equal(
      int(flag.details.missing_quantity, `${tag}: missing_quantity`),
      4,
      `${tag}: missing_quantity`,
    );

    // COGS 10 x 400 = 4000: shortfall units have no cost.
    assert.equal(
      cogsOf(state, la.id, tag) + cogsOf(state, lb.id, tag),
      4000,
      `${tag}: COGS`,
    );
    assert.deepEqual(
      await reportRow(itemId, deviceTime, tag),
      {
        quantity_sold: 14,
        revenue: 7000,
        cogs: 4000,
        gross_profit: 3000,
        oversold_units: 4,
      },
      `${tag}: profit report row`,
    );
  });
});

describe("scenario 5: idempotent re-send", () => {
  const tag = "re-send";
  const resendAll = async (parallel) => {
    const jobs = ["A", "B"].map((t) => async () => {
      const rec = first.rec[t];
      const sale = await upload(tills[t], "sales", rec.sale);
      assert.equal(
        sale.status,
        201,
        `${tag}: till ${t} sale re-send: ${sale.text}`,
      );
      const line = await upload(tills[t], "sale_lines", {
        ...rec.line,
        sale_id: rec.sale.id,
      });
      assert.equal(
        line.status,
        201,
        `${tag}: till ${t} line re-send: ${line.text}`,
      );
    });
    if (parallel) await Promise.all(jobs.map((j) => j()));
    else for (const j of jobs) await j();
  };
  const unchanged = async (label) => {
    const after = await readState(first.itemId);
    // Counts first, so a failure names the table, then every original row.
    for (const key of Object.keys(first.state))
      assert.equal(
        after[key].length,
        first.state[key].length,
        `${tag}: ${label}: count of ${key}`,
      );
    assert.deepEqual(
      after,
      first.state,
      `${tag}: ${label}: rows are unchanged`,
    );
  };

  test("the scenario 1 records exist", () => {
    assert.ok(first, "scenario 1 (till-A-first) did not run");
  });
  test("a re-send of the same sale and line, twice", async () => {
    await resendAll(false);
    await unchanged("after the first re-send");
    await resendAll(false);
    await unchanged("after the second re-send");
  });
  test("a re-send with both tills in parallel", async () => {
    await resendAll(true);
    await unchanged("after the parallel re-send");
  });
  test("a plain insert of an existing sale id is 409 23505 and creates nothing", async () => {
    const rec = first.rec.A;
    const res = await post(
      "/rest/v1/sales",
      { ...bearer(tills.A.token), Prefer: "return=minimal" },
      { ...rec.sale, cashier_id: tills.A.id },
    );
    assert.equal(res.status, 409, `${tag}: plain insert status: ${res.text}`);
    assert.equal(res.code, "23505", `${tag}: plain insert code: ${res.text}`);
    await unchanged("after the plain insert");
  });
});
