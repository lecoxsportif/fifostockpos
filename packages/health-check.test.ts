import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/health-check.mjs against a local fake HTTP server (issue #63), and structural checks
// of .github/workflows/production-health.yml in the style of deploy-workflow.test.ts.

const root = resolve(__dirname, "..");
const KEY = "test-anon-key-must-never-be-printed";

type Handler = (path: string, attempt: number) => number;
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// A fake backend. `handler` gets the path and how many times that path was requested.
function fake(handler: Handler): Promise<string> {
  const seen: Record<string, number> = {};
  return listen(
    createServer((req, res) => {
      const path = req.url ?? "";
      seen[path] = (seen[path] ?? 0) + 1;
      res.writeHead(handler(path, seen[path]!), {
        "content-type": "text/plain",
      });
      res.end(`body-with-${KEY}`);
    }),
  );
}

const healthy: Handler = (path) => {
  if (path.startsWith("/auth/v1/health")) return 200;
  if (path.startsWith("/rest/v1/")) return 200;
  if (path.startsWith("/functions/v1/low-stock-push")) return 405;
  if (path.startsWith("/functions/v1/report-email")) return 405;
  if (path.startsWith("/functions/v1/")) return 401;
  return 404; // PowerSync: any answer below 500 counts
};

function run(env: Record<string, string>) {
  return new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(
      process.execPath,
      [resolve(root, "scripts/health-check.mjs")],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HEALTH_TIMEOUT_MS: "1000",
          HEALTH_RETRY_DELAY_MS: "20",
          ...env,
        },
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => done({ code, out }));
  });
}

const cfg = (url: string, power = url) => ({
  MONITOR_SUPABASE_URL: url,
  MONITOR_SUPABASE_ANON_KEY: KEY,
  MONITOR_POWERSYNC_URL: power,
});

describe("scripts/health-check.mjs", () => {
  it("exits 0 and prints one line per probe when everything is up", async () => {
    const url = await fake(healthy);
    const { code, out } = await run(cfg(url));
    expect(code).toBe(0);
    expect(out.trim().split("\n")).toHaveLength(7);
    expect(out).toContain("OK auth 200 attempts=1");
    expect(out).toContain("OK function:low-stock-push 405 attempts=1");
    expect(out).toContain("OK function:report-email 405 attempts=1");
    expect(out).not.toContain("FAIL");
  });

  it("exits non-zero when one probe keeps answering 500", async () => {
    const url = await fake((p, n) =>
      p.startsWith("/rest/v1/") ? 500 : healthy(p, n),
    );
    const { code, out } = await run(cfg(url));
    expect(code).not.toBe(0);
    expect(out).toContain("FAIL rest 500 attempts=3");
    expect(out).toContain("OK auth 200 attempts=1");
  });

  it("fails an Edge Function that answers 404 or 200", async () => {
    const url = await fake((p, n) =>
      p.startsWith("/functions/v1/admin-users")
        ? 404
        : p.startsWith("/functions/v1/photo-integrity")
          ? 200
          : healthy(p, n),
    );
    const { code, out } = await run(cfg(url));
    expect(code).not.toBe(0);
    expect(out).toContain("FAIL function:admin-users 404");
    expect(out).toContain("FAIL function:photo-integrity 200");
  });

  it("fails on a closed port without hanging", async () => {
    const url = await fake(healthy);
    const dead = await fake(healthy);
    await new Promise((r) => servers.pop()!.close(r));
    const started = Date.now();
    const { code, out } = await run(cfg(url, dead));
    expect(code).not.toBe(0);
    expect(out).toContain("FAIL powersync refused attempts=3");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("passes when a probe fails twice and then passes (retry)", async () => {
    const url = await fake((p, n) =>
      p.startsWith("/auth/v1/health") && n < 3 ? 503 : healthy(p, n),
    );
    const { code, out } = await run(cfg(url));
    expect(code).toBe(0);
    expect(out).toContain("OK auth 200 attempts=3");
  });

  it("one failed attempt then success is not a failure", async () => {
    const url = await fake((p, n) =>
      p.startsWith("/rest/v1/") && n === 1 ? 502 : healthy(p, n),
    );
    const { code, out } = await run(cfg(url));
    expect(code).toBe(0);
    expect(out).toContain("OK rest 200 attempts=2");
  });

  it("times out a silent server instead of waiting", async () => {
    const silent = await listen(createServer(() => {}));
    const url = await fake(healthy);
    const { code, out } = await run({
      ...cfg(url, silent),
      HEALTH_TIMEOUT_MS: "100",
    });
    expect(code).not.toBe(0);
    expect(out).toContain("FAIL powersync timeout attempts=3");
  });

  it("never prints the key or a response body", async () => {
    const good = await fake(healthy);
    const bad = await fake(() => 500);
    for (const url of [good, bad]) {
      const { out } = await run(cfg(url));
      expect(out).not.toContain(KEY);
      expect(out).not.toContain("body-with");
    }
  });

  it("sends the anon key to Auth and REST but no credentials to the functions", async () => {
    const seen: Record<string, string | undefined> = {};
    const url = await listen(
      createServer((req, res) => {
        seen[req.url ?? ""] = req.headers.apikey as string | undefined;
        res.writeHead(healthy(req.url ?? "", 1)).end();
      }),
    );
    await run(cfg(url));
    expect(seen["/auth/v1/health"]).toBe(KEY);
    expect(seen["/rest/v1/"]).toBe(KEY);
    expect(seen["/functions/v1/admin-users"]).toBeUndefined();
  });

  it("succeeds with a warning and a summary line when a variable is empty", async () => {
    const url = await fake(() => 500);
    const { code, out } = await run({ ...cfg(url), MONITOR_POWERSYNC_URL: "" });
    expect(code).toBe(0);
    expect(out).toContain("::warning::MONITOR_POWERSYNC_URL is not set");
    expect(out).toContain("Monitoring not configured");
    expect(out).not.toContain("FAIL");
  });

  it("names every missing variable", async () => {
    const { code, out } = await run({});
    expect(code).toBe(0);
    for (const n of [
      "MONITOR_SUPABASE_URL",
      "MONITOR_SUPABASE_ANON_KEY",
      "MONITOR_POWERSYNC_URL",
    ])
      expect(out).toContain(`::warning::${n}`);
  });
});

describe("production-health workflow", () => {
  const text = readFileSync(
    resolve(root, ".github/workflows/production-health.yml"),
    "utf8",
  );
  const code = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

  it("is triggered only by schedule and workflow_dispatch", () => {
    const on = /^on:\n((?: {2}.*\n|\n)+)/m.exec(code + "\n")![1]!;
    expect(on).toMatch(/^ {2}schedule:$/m);
    expect(on).toMatch(/^ {4}- cron: "[^"]+"$/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(on).not.toMatch(/push|pull_request|tags/);
  });

  it("has no environment and references no secret", () => {
    expect(code).not.toMatch(/\benvironment:/);
    expect(code).not.toMatch(/\bsecrets\./);
    expect(code).not.toMatch(/secrets: inherit/);
  });

  it("reads exactly the three monitor variables", () => {
    const names = [...code.matchAll(/\bvars\.(\w+)/g)].map((m) => m[1]);
    expect(names.sort()).toEqual([
      "MONITOR_POWERSYNC_URL",
      "MONITOR_SUPABASE_ANON_KEY",
      "MONITOR_SUPABASE_URL",
    ]);
  });

  it("has exactly contents: read and issues: write permissions", () => {
    expect(code).toMatch(
      /^permissions:\n {2}contents: read\n {2}issues: write\n/m,
    );
    expect(code.match(/permissions:/g)).toHaveLength(1);
  });

  it("serialises runs without cancelling one in progress", () => {
    expect(code).toMatch(
      /^concurrency:\n {2}group: production-health\n {2}cancel-in-progress: false$/m,
    );
  });

  it("uses only actions/checkout and the repository script", () => {
    const used = [...code.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(used).toEqual(["actions/checkout@v4"]);
    expect(code).toContain("node scripts/health-check.mjs");
  });

  it("alerts through a production-alert issue and closes it on recovery", () => {
    expect(code).toContain("Production health check failing");
    expect(code).toContain("gh label create production-alert");
    expect(code).toContain("gh issue create");
    expect(code).toContain("gh issue comment");
    expect(code).toContain("gh issue close");
  });
});
