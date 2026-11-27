// Production health probes (#63). Node built-ins only. Run by .github/workflows/production-health.yml
// and by hand: MONITOR_SUPABASE_URL=... MONITOR_SUPABASE_ANON_KEY=... MONITOR_POWERSYNC_URL=... node scripts/health-check.mjs
//
// One line per probe: name, status code or error word (timeout, refused, error), attempts.
// It never prints a key, a header or a response body. Exit code 1 if any probe fails.
// If a variable is empty the run succeeds with a ::warning:: and a job summary line (nothing is
// alarmed before the real project exists).
//
// HEALTH_TIMEOUT_MS and HEALTH_RETRY_DELAY_MS (default 10000 each) exist so the tests are fast.
import { appendFileSync } from "node:fs";

const TIMEOUT_MS = Number(process.env.HEALTH_TIMEOUT_MS ?? 10_000);
const RETRY_DELAY_MS = Number(process.env.HEALTH_RETRY_DELAY_MS ?? 10_000);
const ATTEMPTS = 3;
// Unauthenticated GET, checked against the local stack with `supabase functions serve`:
// admin-users and photo-integrity answer 401; low-stock-push and report-email (verify_jwt = false, POST only)
// answer 405 before they look at credentials. All four are "alive and refusing".
const FUNCTIONS = {
  "admin-users": [401, 403],
  "low-stock-push": [401, 403, 405],
  "report-email": [401, 403, 405],
  "photo-integrity": [401, 403],
};

const names = [
  "MONITOR_SUPABASE_URL",
  "MONITOR_SUPABASE_ANON_KEY",
  "MONITOR_POWERSYNC_URL",
];
const missing = names.filter((n) => !(process.env[n] ?? "").trim());
if (missing.length > 0) {
  for (const n of missing)
    console.log(
      `::warning::${n} is not set, production monitoring is not configured`,
    );
  const line = `Monitoring not configured: missing ${missing.join(", ")}. No check was made.`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
    } catch {
      // The summary is a courtesy
    }
  }
  process.exit(0);
}

const base = process.env.MONITOR_SUPABASE_URL.trim().replace(/\/+$/, "");
const anon = process.env.MONITOR_SUPABASE_ANON_KEY.trim();
const powersync = process.env.MONITOR_POWERSYNC_URL.trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request: returns a status number or an error word. Never throws, never returns a body.
async function once(url, headers) {
  try {
    const res = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return res.status;
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError")
      return "timeout";
    const code = String(err?.cause?.code ?? "");
    return code === "ECONNREFUSED" ? "refused" : "error";
  }
}

async function probe(name, url, headers, ok) {
  let result;
  let attempts = 0;
  while (attempts < ATTEMPTS) {
    attempts += 1;
    result = await once(url, headers);
    if (typeof result === "number" && ok(result)) break;
    if (attempts < ATTEMPTS) await sleep(RETRY_DELAY_MS);
  }
  const pass = typeof result === "number" && ok(result);
  console.log(`${pass ? "OK" : "FAIL"} ${name} ${result} attempts=${attempts}`);
  return pass;
}

const auth = { apikey: anon };
const probes = [
  ["auth", `${base}/auth/v1/health`, auth, (s) => s === 200],
  // The REST root with the anon key answers 200 locally (the OpenAPI document); any answer
  // below 500 proves the API and its database connection are up.
  ["rest", `${base}/rest/v1/`, auth, (s) => s < 500],
  ...Object.entries(FUNCTIONS).map(([fn, expected]) => [
    `function:${fn}`,
    `${base}/functions/v1/${fn}`,
    {},
    (s) => expected.includes(s),
  ]),
  ["powersync", powersync, {}, (s) => s < 500],
];

const results = await Promise.all(probes.map((p) => probe(...p)));
process.exit(results.every(Boolean) ? 0 : 1);
