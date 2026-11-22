// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanBuild } from "./scan-build.mjs";

const SCRIPT = join(__dirname, "scan-build.mjs");
const enc = (o: unknown) =>
  Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (role: string) =>
  `${enc({ alg: "HS256" })}.${enc({ role })}.c2lnbmF0dXJl`;

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "scan-build-"));
  mkdirSync(join(root, ".next", "static", "chunks"), { recursive: true });
  mkdirSync(join(root, ".next", "server", "app"), { recursive: true });
  mkdirSync(join(root, ".next", "cache"), { recursive: true });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(env: Record<string, string> = {}) {
  const clean = { ...process.env };
  delete clean.SUPABASE_SERVICE_ROLE_KEY;
  return spawnSync(process.execPath, [SCRIPT, "--root", root], {
    encoding: "utf8",
    env: { ...clean, ...env },
  });
}

const put = (rel: string, text: string) =>
  writeFileSync(join(root, ".next", rel), text);

describe("scan-build", () => {
  it("passes a clean build", () => {
    put("static/chunks/a.js", "console.log('hello')");
    put("server/app/page.js", "export {}");
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("2 files scanned");
  });

  it("passes a build that holds only the anon key", () => {
    put("server/app/page.js", `const key = "${jwt("anon")}";`);
    expect(run().status).toBe(0);
  });

  const findings: [string, string, string][] = [
    ["a service_role JWT", `x("${jwt("service_role")}")`, "service_role JWT"],
    ["the text sb_secret_", "const k = 'sb_secret_abcdef'", "sb_secret_ key"],
    [
      "the text SERVICE_ROLE",
      "process.env.SUPABASE_SERVICE_ROLE_KEY",
      "SERVICE_ROLE text",
    ],
  ];
  it.each(findings)(
    "fails on %s, naming the file and the rule",
    (_n, text, rule) => {
      put("static/chunks/leak.js", text);
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(join(".next", "static", "chunks", "leak.js"));
      expect(r.stderr).toContain(rule);
    },
  );

  it("fails on the value of SUPABASE_SERVICE_ROLE_KEY when it is set, without printing it", () => {
    const value = "opaque-service-key-value-123456";
    put("server/app/page.js", `log("${value}")`);
    expect(run().status).toBe(0);
    const r = run({ SUPABASE_SERVICE_ROLE_KEY: value });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("value of SUPABASE_SERVICE_ROLE_KEY");
    expect(r.stderr + r.stdout).not.toContain(value);
  });

  it("never prints a secret it finds", () => {
    const token = jwt("service_role");
    put("static/chunks/leak.js", token);
    const r = run();
    expect(r.stderr + r.stdout).not.toContain(token);
  });

  it("does not look in .next/cache", () => {
    put("static/chunks/a.js", "ok");
    writeFileSync(join(root, ".next", "cache", "x.js"), "sb_secret_abc");
    expect(run().status).toBe(0);
  });

  it("walks nested folders", () => {
    mkdirSync(join(root, ".next", "server", "deep", "er"), { recursive: true });
    put("server/deep/er/x.js", "SERVICE_ROLE");
    expect(run().status).toBe(1);
  });

  it("exits 2 when there is no build output", () => {
    rmSync(join(root, ".next"), { recursive: true });
    expect(run().status).toBe(2);
  });

  it("can be called as a function", () => {
    put("static/chunks/a.js", "sb_secret_x");
    expect(scanBuild(root, undefined).findings).toEqual([
      {
        file: join(".next", "static", "chunks", "a.js"),
        rule: "sb_secret_ key",
      },
    ]);
  });
});
